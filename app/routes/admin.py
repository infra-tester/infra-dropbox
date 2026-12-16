from datetime import datetime, timedelta, timezone

from flask import Blueprint, jsonify, request, session

from app import rate_limit
from app.db import db_connection, storage_usage
from app.security import (
    admin_denied,
    admin_authorized,
    configured_admin_password,
    require_admin,
    request_json_object,
)
from app.settings import SettingsError, current_settings, save_settings

admin_bp = Blueprint("admin_api", __name__)


@admin_bp.route("/api/admin/login", methods=["POST"])
def login_admin():
    if not configured_admin_password():
        return admin_denied()

    client_ip = request.remote_addr or "unknown"
    waiting = rate_limit.locked_for(client_ip)
    if waiting:
        response = jsonify({
            "error": "Too many failed sign-in attempts. Try again later."
        })
        response.status_code = 429
        response.headers["Retry-After"] = str(waiting)
        return response

    data = request_json_object()
    if not admin_authorized(data.get("password")):
        rate_limit.record_failure(client_ip)
        return admin_denied()

    rate_limit.record_success(client_ip)
    session.clear()
    session["admin"] = True
    return "", 204


@admin_bp.route("/api/admin/logout", methods=["POST"])
def logout_admin():
    session.clear()
    return "", 204


@admin_bp.route("/api/admin/status")
def admin_status():
    configured = bool(configured_admin_password())
    return jsonify({
        "configured": configured,
        "unlocked": configured and bool(session.get("admin")),
    })


@admin_bp.route("/api/admin/settings", methods=["GET", "POST"])
@require_admin
def admin_settings():
    if request.method == "POST":
        try:
            return jsonify(save_settings(request_json_object())), 200
        except SettingsError as error:
            return jsonify({"error": str(error)}), 400
    return jsonify(current_settings())


OLD_FILES_DAYS = 30


@admin_bp.route("/api/admin/stats")
@require_admin
def admin_stats():
    now = datetime.now(timezone.utc)
    start_of_today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    old_cutoff = now - timedelta(days=OLD_FILES_DAYS)

    with db_connection() as conn:
        messages = conn.execute("SELECT COUNT(*) FROM message").fetchone()[0]
        files = conn.execute("SELECT COUNT(*) FROM shared_file").fetchone()[0]
        used_bytes = storage_usage(conn)
        messages_today = conn.execute(
            "SELECT COUNT(*) FROM message WHERE created_at >= ?",
            (start_of_today.isoformat(),),
        ).fetchone()[0]
        files_today = conn.execute(
            "SELECT COUNT(*) FROM shared_file WHERE created_at >= ?",
            (start_of_today.isoformat(),),
        ).fetchone()[0]
        largest_files = conn.execute(
            "SELECT id, filename, size FROM shared_file "
            "ORDER BY size DESC, id DESC LIMIT 5"
        ).fetchall()
        old_files_count, old_files_bytes = conn.execute(
            "SELECT COUNT(*), COALESCE(SUM(size), 0) FROM shared_file "
            "WHERE created_at < ?",
            (old_cutoff.isoformat(),),
        ).fetchone()

    return jsonify({
        "messages": messages,
        "files": files,
        "used_bytes": used_bytes,
        "max_bytes": current_settings()["max_storage_bytes"],
        "max_file_bytes": current_settings()["max_file_bytes"],
        "messages_today": messages_today,
        "files_today": files_today,
        "largest_files": [
            {"id": row[0], "filename": row[1], "size": row[2]}
            for row in largest_files
        ],
        "old_files_days": OLD_FILES_DAYS,
        "old_files_count": old_files_count,
        "old_files_bytes": old_files_bytes,
    })
