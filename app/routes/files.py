import hashlib
import logging
import os
import re
import sqlite3
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from flask import (
    Blueprint,
    abort,
    current_app,
    jsonify,
    request,
    send_from_directory,
)
from werkzeug.http import parse_options_header
from werkzeug.utils import secure_filename

from app.config import format_size
from app.db import (
    db_connection,
    database_path,
    file_metadata,
    storage_usage,
    upload_directory,
)
from app.security import request_json_object, require_admin

files_bp = Blueprint("files_api", __name__)

_READ_CHUNK = 1024 * 1024
_MAX_HEADER_LINE = 16 * 1024
_EXTENSION_PATTERN = re.compile(r"^\.[a-z0-9]{1,16}$")


class _BadUpload(Exception):
    """The multipart request body is not valid."""


class _MultipartReader:
    """Read a multipart/form-data body from the raw request stream."""

    def __init__(self, stream, boundary):
        self.stream = stream
        self.marker = b"\r\n--" + boundary
        self.buffer = b""
        self.eof = False
        self.final = False

    def _fill(self):
        if self.eof:
            return False
        chunk = self.stream.read(_READ_CHUNK)
        if not chunk:
            self.eof = True
            return False
        self.buffer += chunk
        return True

    def readline(self):
        while True:
            index = self.buffer.find(b"\r\n")
            if index != -1:
                if index > _MAX_HEADER_LINE:
                    raise _BadUpload()
                line = self.buffer[:index]
                self.buffer = self.buffer[index + 2:]
                return line
            if len(self.buffer) > _MAX_HEADER_LINE:
                raise _BadUpload()
            if not self._fill():
                raise _BadUpload()

    def exists(self, boundary):
        # Some clients put a blank line before the first boundary.
        line = self.readline()
        if not line:
            line = self.readline()
        return line == b"--" + boundary

    def read_headers(self):
        headers = {}
        while True:
            line = self.readline()
            if not line:
                return headers
            name, separator, value = line.partition(b":")
            if not separator:
                raise _BadUpload()
            headers[name.strip().lower().decode("latin1")] = (
                value.strip().decode("latin1")
            )

    def _at_empty_part_boundary(self):
        # An empty part has no CRLF between its headers and the next boundary.
        delimiter = self.marker[2:]
        needed = len(delimiter) + 2
        while len(self.buffer) < needed:
            if not self._fill():
                return False
        suffix = self.buffer[len(delimiter):needed]
        if self.buffer.startswith(delimiter) and suffix in (b"--", b"\r\n"):
            self.buffer = self.buffer[needed:]
            self.final = suffix == b"--"
            return True
        return False

    def _consume_boundary_suffix(self):
        while len(self.buffer) < 2:
            if not self._fill():
                raise _BadUpload()
        if self.buffer.startswith(b"--"):
            self.buffer = self.buffer[2:]
            self.final = True
        elif self.buffer.startswith(b"\r\n"):
            self.buffer = self.buffer[2:]
        else:
            raise _BadUpload()

    def iter_part_data(self):
        if self._at_empty_part_boundary():
            return
        keep = len(self.marker) - 1
        while True:
            index = self.buffer.find(self.marker)
            if index == -1:
                if len(self.buffer) > keep:
                    data = self.buffer[:-keep]
                    self.buffer = self.buffer[-keep:]
                    yield data
                if not self._fill():
                    raise _BadUpload()
                continue

            if index:
                yield self.buffer[:index]
            self.buffer = self.buffer[index + len(self.marker):]
            self._consume_boundary_suffix()
            return


def _file_field_filename(headers):
    disposition, options = parse_options_header(headers.get("content-disposition", ""))
    if disposition != "form-data" or options.get("name") != "file":
        return None
    return options.get("filename")


@files_bp.route("/api/files")
def get_files():
    with db_connection() as conn:
        rows = conn.execute(
            "SELECT id, filename, size, created_at FROM shared_file ORDER BY id DESC"
        ).fetchall()
        used_bytes = storage_usage(conn)

    response = jsonify({
        "files": [file_metadata(row) for row in rows],
        "used_bytes": used_bytes,
        "max_bytes": current_app.config["MAX_STORAGE_SIZE"],
        "max_file_bytes": current_app.config["MAX_FILE_SIZE"],
        "allowed_extensions": sorted(
            current_app.config["ALLOWED_EXTENSIONS"]
        ),
    })
    response.set_etag(hashlib.sha256(response.get_data()).hexdigest())
    response.headers["Cache-Control"] = "no-cache"
    return response.make_conditional(request)


@files_bp.route("/api/files/type-requests", methods=["POST"])
def request_file_type():
    payload = request_json_object()
    raw = payload.get("extension")
    if not isinstance(raw, str):
        return jsonify({"error": "Send a file extension to request."}), 400

    extension = raw.strip().casefold()
    if not extension.startswith("."):
        extension = f".{extension}"
    if not _EXTENSION_PATTERN.match(extension):
        return jsonify({
            "error": "Use a dot and up to 16 letters or numbers, like .svg."
        }), 400

    if extension in current_app.config["ALLOWED_EXTENSIONS"]:
        return jsonify({"extension": extension, "already_allowed": True}), 200

    created_at = datetime.now(timezone.utc).isoformat()
    with db_connection() as conn:
        existing = conn.execute(
            "SELECT id FROM file_type_request WHERE extension = ?",
            (extension,),
        ).fetchone()
        if existing is None:
            conn.execute(
                "INSERT INTO file_type_request (extension, created_at) "
                "VALUES (?, ?)",
                (extension, created_at),
            )

    return jsonify({
        "extension": extension,
        "already_requested": existing is not None,
    }), 200 if existing is not None else 201


@files_bp.route("/api/files", methods=["POST"])
def upload_file():
    mimetype, options = parse_options_header(request.content_type or "")
    boundary = options.get("boundary", "")
    if mimetype != "multipart/form-data" or not boundary:
        return jsonify({"error": "Choose a file to upload."}), 400

    allowed_extensions = current_app.config["ALLOWED_EXTENSIONS"]
    max_file_size = current_app.config["MAX_FILE_SIZE"]
    max_storage_size = current_app.config["MAX_STORAGE_SIZE"]

    directory = upload_directory()
    directory.mkdir(parents=True, exist_ok=True)
    boundary_bytes = boundary.encode("latin1")
    reader = _MultipartReader(request.stream, boundary_bytes)
    temp_path = None
    stored_path = None

    try:
        if not reader.exists(boundary_bytes):
            raise _BadUpload()

        filename = None
        extension = None
        size = 0

        while True:
            headers = reader.read_headers()
            part_filename = _file_field_filename(headers)
            chunks = reader.iter_part_data()

            if part_filename is None or not part_filename:
                for _ in chunks:
                    pass
            else:
                raw_filename = part_filename.replace("\\", "/").rsplit("/", 1)[-1]
                extension = Path(raw_filename).suffix.casefold()
                if extension not in allowed_extensions:
                    return jsonify({"error": "This file type is not allowed."}), 415

                filename = secure_filename(raw_filename)
                if not filename:
                    return jsonify({"error": "The filename is not valid."}), 400

                with tempfile.NamedTemporaryFile(
                    mode="wb", dir=directory, prefix=".upload-", delete=False
                ) as temp_file:
                    temp_path = Path(temp_file.name)
                    for chunk in chunks:
                        size += len(chunk)
                        if size > max_file_size:
                            return jsonify({
                                "error": (
                                    "The file exceeds the "
                                    f"{format_size(max_file_size)} per-file limit."
                                )
                            }), 413
                        temp_file.write(chunk)
                break

            if reader.final:
                break

        if filename is None:
            return jsonify({"error": "Choose a file to upload."}), 400

        stored_name = f"{uuid.uuid4().hex}{extension}"
        stored_path = directory / stored_name
        created_at = datetime.now(timezone.utc).isoformat()

        with db_connection(timeout=30) as conn:
            conn.execute("BEGIN IMMEDIATE")
            used_bytes = storage_usage(conn)
            if used_bytes + size > max_storage_size:
                return jsonify({
                    "error": (
                        "This upload would exceed the "
                        f"{format_size(max_storage_size)} shared storage limit."
                    )
                }), 413

            os.replace(temp_path, stored_path)
            temp_path = None
            conn.execute(
                """INSERT INTO shared_file (filename, stored_name, size, created_at)
                   VALUES (?, ?, ?, ?)""",
                (filename, stored_name, size, created_at),
            )

        return jsonify({
            "file": {
                "filename": filename,
                "size": size,
                "created_at": created_at,
            }
        }), 201
    except _BadUpload:
        return jsonify({"error": "The upload is not valid. Please try again."}), 400
    except (OSError, sqlite3.Error):
        logging.exception("File upload failed")
        if stored_path is not None:
            stored_path.unlink(missing_ok=True)
        return jsonify({"error": "The file could not be saved. Please try again."}), 500
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


@files_bp.route("/api/files/<int:file_id>/download")
def download_file(file_id):
    with db_connection() as conn:
        row = conn.execute(
            "SELECT filename, stored_name FROM shared_file WHERE id = ?",
            (file_id,),
        ).fetchone()

    if row is None:
        abort(404)
    filename, stored_name = row
    if Path(stored_name).name != stored_name:
        abort(404)

    return send_from_directory(
        upload_directory(),
        stored_name,
        as_attachment=True,
        download_name=filename,
        mimetype="application/octet-stream",
    )


@files_bp.route("/api/files/<int:file_id>/delete", methods=["POST"])
@require_admin
def delete_file(file_id):
    directory = upload_directory()
    quarantined_path = None
    stored_path = None
    conn = sqlite3.connect(database_path(), timeout=30)
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT stored_name FROM shared_file WHERE id = ?", (file_id,)
        ).fetchone()
        if row is None:
            conn.rollback()
            return jsonify({"error": "That file no longer exists."}), 404

        stored_name = row[0]
        if Path(stored_name).name != stored_name:
            conn.rollback()
            return jsonify({"error": "The stored file reference is invalid."}), 500

        stored_path = directory / stored_name
        quarantined_path = directory / f".delete-{uuid.uuid4().hex}"
        os.replace(stored_path, quarantined_path)
        conn.execute("DELETE FROM shared_file WHERE id = ?", (file_id,))
        conn.commit()
        quarantined_path.unlink()
        return "", 204
    except (OSError, sqlite3.Error):
        conn.rollback()
        if quarantined_path is not None and quarantined_path.exists():
            try:
                os.replace(quarantined_path, stored_path)
            except OSError:
                logging.exception("Could not restore file after failed deletion")
        logging.exception("File deletion failed")
        return jsonify({"error": "The file could not be deleted. Please try again."}), 500
    finally:
        conn.close()


@files_bp.route("/api/files/clear", methods=["POST"])
@require_admin
def clear_files():
    directory = upload_directory()
    payload = request_json_object()
    older_than_days = payload.get("older_than_days")

    cutoff = None
    if older_than_days is not None:
        if (
            isinstance(older_than_days, bool)
            or not isinstance(older_than_days, int)
            or older_than_days < 1
            or older_than_days > 36500
        ):
            return jsonify({
                "error": "older_than_days must be a positive whole number of days."
            }), 400
        cutoff = (
            datetime.now(timezone.utc) - timedelta(days=older_than_days)
        ).isoformat()

    with db_connection() as conn:
        if cutoff is None:
            rows = conn.execute("SELECT stored_name FROM shared_file").fetchall()
            conn.execute("DELETE FROM shared_file")
        else:
            rows = conn.execute(
                "SELECT stored_name FROM shared_file WHERE created_at < ?",
                (cutoff,),
            ).fetchall()
            conn.execute(
                "DELETE FROM shared_file WHERE created_at < ?", (cutoff,)
            )

    for (stored_name,) in rows:
        if Path(stored_name).name != stored_name:
            logging.error("Refusing to remove an invalid stored file reference.")
            continue
        try:
            (directory / stored_name).unlink(missing_ok=True)
        except OSError:
            logging.exception("Could not remove %s during clear", stored_name)

    return "", 204
