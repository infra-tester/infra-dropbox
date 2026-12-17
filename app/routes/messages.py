import hashlib
import json
import re

from flask import Blueprint, current_app, jsonify, request

from app.db import db_connection, fetch_message, insert_message
from app.security import (
    configured_sms_webhook_secret,
    request_json_object,
    require_admin,
    sms_webhook_authorized,
)

messages_bp = Blueprint("messages_api", __name__)


@messages_bp.route("/api/messages")
def get_messages():
    search = (request.args.get("q") or "").strip()
    response = jsonify(fetch_message(search=search or None))
    response.set_etag(hashlib.sha256(response.get_data()).hexdigest())
    response.headers["Cache-Control"] = "no-cache"
    return response.make_conditional(request)


@messages_bp.route("/api/integrations/sms", methods=["POST"])
def receive_sms():
    if not configured_sms_webhook_secret():
        return jsonify({"error": "SMS integration is not configured."}), 503
    if not sms_webhook_authorized():
        return jsonify({"error": "Invalid SMS integration credentials."}), 401

    data = request_json_object()
    sender = data.get("sender")
    message = data.get("message")
    if (
        not isinstance(sender, str)
        or not sender.strip()
        or any(ord(character) < 32 or ord(character) == 127 for character in sender)
        or not isinstance(message, str)
        or not message.strip()
    ):
        return jsonify({
            "error": "Provide a non-empty sender and message as strings."
        }), 400

    max_length = current_app.config["MAX_MESSAGE_LENGTH"]
    if len(message) > max_length:
        return jsonify({
            "error": f"The message exceeds the {max_length} character limit."
        }), 400

    insert_message(message, sender=sender)
    return jsonify({"status": "stored"}), 201


def message_line_count(content: str) -> int:
    return len(re.split(r"\r\n|\n|\r", content))


@messages_bp.route("/api/messages/<int:message_id>/strike", methods=["POST"])
@require_admin
def strike_message(message_id):
    data = request_json_object()
    action = data.get("action")

    with db_connection() as conn:
        row = conn.execute(
            "SELECT content, struck, struck_lines FROM message WHERE id = ?",
            (message_id,),
        ).fetchone()
        if row is None:
            return jsonify({"error": "That message no longer exists."}), 404

        content, struck_raw, struck_lines_raw = row
        struck = bool(struck_raw)
        struck_lines = set()
        if struck_lines_raw:
            try:
                parsed = json.loads(struck_lines_raw)
            except (TypeError, ValueError):
                parsed = []
            if isinstance(parsed, list):
                struck_lines = {
                    line
                    for line in parsed
                    if isinstance(line, int) and not isinstance(line, bool)
                }

        line_count = message_line_count(content)

        if action == "whole":
            struck = not struck
            struck_lines = set()
        elif action == "line":
            index = data.get("line")
            if (
                not isinstance(index, int)
                or isinstance(index, bool)
                or index < 0
                or index >= line_count
            ):
                return jsonify({"error": "Provide a valid line number."}), 400

            if struck:
                struck = False
                struck_lines = set(range(line_count)) - {index}
            elif index in struck_lines:
                struck_lines.discard(index)
            else:
                struck_lines.add(index)

            if len(struck_lines) == line_count:
                struck = True
                struck_lines = set()
        else:
            return jsonify({"error": "Provide action 'whole' or 'line'."}), 400

        struck_lines_list = sorted(struck_lines)
        conn.execute(
            "UPDATE message SET struck = ?, struck_lines = ? WHERE id = ?",
            (
                1 if struck else 0,
                json.dumps(struck_lines_list) if struck_lines_list else None,
                message_id,
            ),
        )

    return jsonify({"struck": struck, "struck_lines": struck_lines_list})


@messages_bp.route("/api/messages/<int:message_id>/delete", methods=["POST"])
@require_admin
def delete_message(message_id):
    with db_connection() as conn:
        cursor = conn.execute("DELETE FROM message WHERE id = ?", (message_id,))

    if cursor.rowcount == 0:
        return jsonify({"error": "That message no longer exists."}), 404
    return "", 204


@messages_bp.route("/api/messages/clear", methods=["POST"])
@require_admin
def clear_messages():
    with db_connection() as conn:
        conn.execute("DELETE FROM message")

    return "", 204
