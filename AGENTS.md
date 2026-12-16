# AGENTS.md — Infra Dropbox

Project guide for coding agents. Read this before you change code.

## What this is

Infra Dropbox is a small Flask web app for a LAN. Devices on the same network
can post short messages and upload or download shared files. An admin page
controls file limits, allowed file types, and bulk cleanup. A webhook stores
SMS messages that an Android app forwards.

Key facts:

- Python 3 with Flask 3.1 and Waitress 3.0. No build step and no Node.
- SQLite database and uploaded files live in `~/.lan-dropbox`.
- The browser UI is server-rendered Jinja templates plus plain JS and CSS.
  There is no framework and no bundler.
- Passwords and secrets come only from environment variables:
  `ADMIN_PASSWORD` (optional) and `SMS_WEBHOOK_SECRET` (optional). Never write
  them to disk.

## Commands

```bash
pip install -r requirements.txt     # install pinned deps
python run.py                       # start the server on 0.0.0.0:5000
python -m unittest discover -s tests  # run all tests
```

Windows background service (PowerShell):

```powershell
.\scripts\start.ps1
.\scripts\status.ps1
.\scripts\stop.ps1
```

Run the smallest check that matches your change: one unittest module for a
route or helper change, or a quick import/start for a script change. Full
suite only when the change is broad.

## Layout

```
app/__init__.py       create_app() factory, CSRF check, security headers, error handlers
app/config.py         paths, default limits, allowed extensions, env secrets
app/db.py             SQLite connection helper, schema creation, message queries
app/settings.py       persisted admin settings (file size, storage, extensions)
app/security.py       admin session/auth helpers, SMS bearer auth
app/rate_limit.py     in-memory login lockout per client IP
app/network.py        LAN IP detection for the "open on another device" panel
app/routes/pages.py   "/" dashboard, /api/network, /send, legacy redirects
app/routes/messages.py /api/messages, SMS webhook, delete/clear (admin)
app/routes/files.py   /api/files list/upload/download/delete/clear
app/routes/admin.py   /api/admin login, logout, status, settings, stats
server.py             Waitress server, instance lock, shutdown middleware
run.py                Entry point: create_app() then server.run()
web/templates/        base.html and app.html (single dashboard page)
web/assets/css/       base, messages, files, admin styles
web/assets/js/       common.js (IDB global), messages.js, files.js, admin.js, admin-page.js
scripts/              start.ps1 / status.ps1 / stop.ps1 for Windows
tests/                unittest suite; tests/support.py has make_client()
docs/                 design notes, e.g. windows-background-service.md
```

## Backend conventions

- Register routes on the existing blueprints in `app/routes/`. Do not add new
  blueprints unless a new domain appears.
- Use `db_connection()` from `app/db.py` for database work. Use parameterized
  SQL only.
- Use `@require_admin` for any admin-only endpoint. It checks
  `ADMIN_PASSWORD` first and returns 503 when unset, 401 when not signed in.
- All API errors return JSON: `{"error": "..."}` with a suitable status code.
- Do not hardcode limits. Read `MAX_FILE_SIZE`, `MAX_STORAGE_SIZE`,
  `MAX_MESSAGE_LENGTH`, and `ALLOWED_EXTENSIONS` from `current_app.config`.
  Admin changes to `setting` call `sync_config()` and apply at once.
- Uploads stream in 1 MB chunks to a temp file, check per-file and total
  storage limits, move into place, then insert the row. Keep this order and
  clean up temp files in `finally`.
- State-changing requests need a same-origin `Origin` or `Referer` header.
  Only `/api/integrations/sms` is exempt (it uses bearer auth).
- `server.py` and `run.py` drive the real server. Tests build the app with
  `create_app({...})` and override `DATABASE_PATH` and `UPLOAD_DIR`.

## Frontend conventions

- One page: `app.html` renders the dashboard, and routes like `/messages`
  redirect back to `/#messages`.
- JS is plain browser JS with no modules. `common.js` defines the global `IDB`
  helper object. Use it for status text, copying, and shared behavior.
- Use `fetch("/api/...")` with JSON. Show errors in the page status elements,
  not with `alert()`.
- Use CSS classes in the existing files. Respect the two-column grid and the
  responsive layout in `base.css`.
- The Content-Security-Policy allows only same-origin scripts and styles. Do
  not add inline `<script>`, inline event handlers, or CDN links.

## Security rules

- Never log, echo, or store `ADMIN_PASSWORD` or `SMS_WEBHOOK_SECRET`.
- Compare secrets with `hmac.compare_digest`.
- Keep filenames sanitized with `secure_filename` and stored names generated
  by the server (`uuid4` + extension). Never trust a client path.
- Keep `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and the
  CSP headers in `app/__init__.py`.
- Do not weaken the login rate limit in `app/rate_limit.py`.

## Tests

- Put tests in `tests/test_*.py` as `unittest.TestCase` classes.
- Use `tests/support.py:make_client(app)` because it adds the `Origin` header.
  Pass `origin=None` or custom headers to test rejection cases.
- Use a temporary directory for `DATABASE_PATH` and `UPLOAD_DIR` in each test
  fixture. Never touch the real `~/.lan-dropbox` data.
- Add or update a test when you change a route, validation rule, or limit.
