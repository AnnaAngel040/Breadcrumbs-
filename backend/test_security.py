"""
test_security.py

End-to-end security tests for all five hardened controls using an isolated
temporary SQLite database and direct in-process ASGI calls (no httpx needed).

Run with:
    python -m pytest test_security.py -v
"""

import asyncio
import json
import os
import tempfile
from urllib.parse import urlencode

import pytest

# Configure isolated test environment BEFORE importing app modules
_TMP_DB_DIR = tempfile.mkdtemp(prefix="breadcrumbs_sec_test_")
os.environ["DB_PATH"] = os.path.join(_TMP_DB_DIR, "test.db")
os.environ["USE_MOCK_MODEL"] = "true"
os.environ["USE_MOCK_TRANSCRIPTION"] = "true"
os.environ["USE_OLLAMA_REASONING"] = "false"
os.environ["JWT_SECRET"] = "test-secret-key-for-pytest-only-do-not-use-in-prod"
os.environ["ALLOWED_ORIGINS"] = "https://breadcrumbs.example,http://localhost:5173"
os.environ["ENABLE_DEBUG_ROUTES"] = "false"
os.environ["ADMIN_API_KEY"] = "super-secret-admin-key"
os.environ["MAX_AUDIO_UPLOAD_MB"] = "1"
os.environ["AUDIO_RATE_LIMIT_PER_MINUTE"] = "2"
os.environ["AUTH_RATE_LIMIT_PER_MINUTE"] = "50"

from app import database, main, security

database.init_db(os.environ["DB_PATH"])


def _asgi_request(
    method: str,
    path: str,
    *,
    headers: dict[str, str] | None = None,
    json_body: dict | None = None,
    raw_body: bytes | None = None,
    query: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], bytes]:
    body = raw_body if raw_body is not None else (json.dumps(json_body).encode("utf-8") if json_body is not None else b"")
    req_headers: list[tuple[bytes, bytes]] = []
    hdrs = dict(headers or {})
    if json_body is not None and "content-type" not in {k.lower() for k in hdrs}:
        hdrs["content-type"] = "application/json"
    for k, v in hdrs.items():
        req_headers.append((k.lower().encode("latin-1"), v.encode("latin-1")))
    req_headers.append((b"content-length", str(len(body)).encode("latin-1")))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method.upper(),
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": urlencode(query or {}).encode("ascii"),
        "headers": req_headers,
        "client": ("127.0.0.1", 50000),
        "server": ("testserver", 80),
    }

    sent_body = False
    status_code = 0
    resp_headers: dict[str, str] = {}
    chunks: list[bytes] = []

    async def receive():
        nonlocal sent_body
        if not sent_body:
            sent_body = True
            return {"type": "http.request", "body": body, "more_body": False}
        return {"type": "http.disconnect"}

    async def send(message):
        nonlocal status_code
        if message["type"] == "http.response.start":
            status_code = message["status"]
            for k, v in message.get("headers", []):
                resp_headers[k.decode("latin-1").lower()] = v.decode("latin-1")
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))

    asyncio.run(main.app(scope, receive, send))
    return status_code, resp_headers, b"".join(chunks)


def _multipart_audio(filename: str, content_type: str, data: bytes) -> tuple[str, bytes]:
    boundary = "----BreadcrumbsTestBoundary"
    parts = [
        f"--{boundary}\r\n".encode("utf-8"),
        f'Content-Disposition: form-data; name="audio"; filename="{filename}"\r\n'.encode("utf-8"),
        f"Content-Type: {content_type}\r\n\r\n".encode("utf-8"),
        data,
        f"\r\n--{boundary}--\r\n".encode("utf-8"),
    ]
    return f"multipart/form-data; boundary={boundary}", b"".join(parts)


@pytest.fixture(autouse=True)
def reset_db_and_limits(monkeypatch):
    with database.get_conn() as conn:
        for table in ("consent_invites", "therapist_patient_links", "therapist_profiles", "entries", "accounts"):
            conn.execute(f"DELETE FROM {table}")
        conn.commit()
    security.rate_limiter.reset()
    monkeypatch.setattr(security, "ENABLE_DEBUG_ROUTES", False)
    yield


def _register(user_id: str, password: str = "StrongPass123!", role: str = "patient", name: str = "Test User") -> tuple[str, dict]:
    status, _, body = _asgi_request(
        "POST",
        "/accounts",
        json_body={
            "user_id": user_id,
            "display_name": name,
            "role": role,
            "password": password,
            "email": f"{user_id}@example.com",
        },
    )
    assert status == 201, body
    data = json.loads(body)
    assert "password_hash" not in json.dumps(data)
    return data["access_token"], data["account"]


# ─── 1. Auth & Ownership ──────────────────────────────────────────────────────

def test_protected_routes_require_login():
    for method, path in [
        ("GET", "/accounts/alice"),
        ("GET", "/users/alice/overview"),
        ("GET", "/users/alice/entries"),
        ("DELETE", "/users/alice/entries"),
        ("POST", "/entries/text"),
        ("GET", "/therapists/dr_bob/patients"),
    ]:
        status, _, _ = _asgi_request(method, path, json_body={"transcript": "hi"} if method == "POST" else None)
        assert status == 401, f"{method} {path} should require auth, got {status}"


def test_login_verifies_password_and_blocks_wrong_password():
    _register("alice_01", password="CorrectHorseBattery1")

    ok_status, _, ok_body = _asgi_request(
        "POST", "/auth/login", json_body={"user_id": "alice_01", "password": "CorrectHorseBattery1"}
    )
    assert ok_status == 200
    assert json.loads(ok_body)["access_token"]

    bad_status, _, bad_body = _asgi_request(
        "POST", "/auth/login", json_body={"user_id": "alice_01", "password": "wrong-password"}
    )
    assert bad_status == 401

    unknown_status, _, unknown_body = _asgi_request(
        "POST", "/auth/login", json_body={"user_id": "no_such_user", "password": "wrong-password"}
    )
    assert unknown_status == 401
    # Generic message avoids username enumeration
    assert json.loads(bad_body)["detail"] == json.loads(unknown_body)["detail"]


def test_ownership_is_enforced_and_text_entry_ignores_spoofed_user_id():
    alice_token, _ = _register("alice_02")
    bob_token, _ = _register("bob_02")

    # Alice tries to submit with spoofed user_id="bob_02" -> stored under alice_02
    status, _, body = _asgi_request(
        "POST",
        "/entries/text",
        headers={"Authorization": f"Bearer {alice_token}"},
        json_body={"user_id": "bob_02", "transcript": "Feeling stressed about work deadlines"},
    )
    assert status == 200
    assert json.loads(body)["user_id"] == "alice_02"

    # Bob cannot read Alice's account, overview, entries, or delete Alice's data
    for method, path in [
        ("GET", "/accounts/alice_02"),
        ("GET", "/users/alice_02/overview"),
        ("GET", "/users/alice_02/entries"),
        ("DELETE", "/users/alice_02/entries"),
    ]:
        st, _, _ = _asgi_request(method, path, headers={"Authorization": f"Bearer {bob_token}"})
        assert st == 403, f"Bob should get 403 on {method} {path}, got {st}"


# ─── 2. Dev / Debug Routes ────────────────────────────────────────────────────

def test_debug_routes_hidden_by_default_and_require_admin_key_when_enabled(monkeypatch):
    alice_token, _ = _register("alice_03")

    for path in ["/admin/users", "/users/alice_03/report", "/users/alice_03/threads"]:
        st, _, _ = _asgi_request("GET", path, headers={"Authorization": f"Bearer {alice_token}"})
        assert st == 404, f"{path} should be 404 when ENABLE_DEBUG_ROUTES=false, got {st}"

    # When enabled, still requires valid X-Admin-Key
    monkeypatch.setattr(security, "ENABLE_DEBUG_ROUTES", True)
    for path in ["/admin/users", "/users/alice_03/report", "/users/alice_03/threads"]:
        st_no_key, _, _ = _asgi_request("GET", path)
        assert st_no_key == 403
        st_bad_key, _, _ = _asgi_request("GET", path, headers={"X-Admin-Key": "wrong"})
        assert st_bad_key == 403
        st_ok, _, _ = _asgi_request("GET", path, headers={"X-Admin-Key": "super-secret-admin-key"})
        assert st_ok == 200


# ─── 3. Patient Consent for Therapist Linking ─────────────────────────────────

def test_therapist_linking_requires_single_use_patient_consent_code():
    pat_token, _ = _register("pat_01", role="patient")
    other_pat_token, _ = _register("pat_02", role="patient")
    th_token, _ = _register("dr_01", role="therapist")

    # Therapist tries to link without a valid code -> 403
    st_bad, _, _ = _asgi_request(
        "POST",
        "/therapists/dr_01/patients/pat_01",
        headers={"Authorization": f"Bearer {th_token}"},
        json_body={"consent_code": "INVALID1"},
    )
    assert st_bad == 403

    # Patient generates a single-use consent code
    st_code, _, code_body = _asgi_request(
        "POST",
        "/users/pat_01/consent-codes",
        headers={"Authorization": f"Bearer {pat_token}"},
    )
    assert st_code == 201
    code = json.loads(code_body)["consent_code"]

    # Code cannot be used for a different patient
    st_wrong_pat, _, _ = _asgi_request(
        "POST",
        "/therapists/dr_01/patients/pat_02",
        headers={"Authorization": f"Bearer {th_token}"},
        json_body={"consent_code": code},
    )
    assert st_wrong_pat == 403

    # Valid code works once
    st_ok, _, _ = _asgi_request(
        "POST",
        "/therapists/dr_01/patients/pat_01",
        headers={"Authorization": f"Bearer {th_token}"},
        json_body={"consent_code": code},
    )
    assert st_ok == 201

    # Reusing the same code fails
    st_reuse, _, _ = _asgi_request(
        "POST",
        "/therapists/dr_01/patients/pat_01",
        headers={"Authorization": f"Bearer {th_token}"},
        json_body={"consent_code": code},
    )
    assert st_reuse == 403

    # Linked therapist can read patient report
    st_rep, _, _ = _asgi_request(
        "GET",
        "/therapists/dr_01/patients/pat_01/report",
        headers={"Authorization": f"Bearer {th_token}"},
    )
    assert st_rep == 200

    # Patient revokes consent -> therapist immediately loses access
    st_rev, _, _ = _asgi_request(
        "DELETE",
        "/users/pat_01/therapists/dr_01/link",
        headers={"Authorization": f"Bearer {pat_token}"},
    )
    assert st_rev == 200

    st_after, _, _ = _asgi_request(
        "GET",
        "/therapists/dr_01/patients/pat_01/report",
        headers={"Authorization": f"Bearer {th_token}"},
    )
    assert st_after == 403


# ─── 4. CORS Restrictions ─────────────────────────────────────────────────────

def test_cors_allows_only_configured_origins():
    st_ok, hdrs_ok, _ = _asgi_request(
        "OPTIONS",
        "/health",
        headers={
            "Origin": "https://breadcrumbs.example",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert st_ok == 200
    assert hdrs_ok.get("access-control-allow-origin") == "https://breadcrumbs.example"

    st_evil, hdrs_evil, _ = _asgi_request(
        "OPTIONS",
        "/health",
        headers={
            "Origin": "https://evil-attacker.example",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert "access-control-allow-origin" not in hdrs_evil


# ─── 5. Audio Upload Validation & Rate Limiting ───────────────────────────────

def test_audio_upload_validates_extension_size_and_rate_limit():
    token, _ = _register("audio_user")

    # Bad extension rejected with 400
    ct, body = _multipart_audio("payload.exe", "application/octet-stream", b"fake")
    st_ext, _, _ = _asgi_request(
        "POST",
        "/entries/audio",
        headers={"Authorization": f"Bearer {token}", "Content-Type": ct},
        raw_body=body,
    )
    assert st_ext == 400

    # Oversized audio rejected with 413 (>1 MB test limit)
    ct, body = _multipart_audio("big.webm", "audio/webm", b"x" * (1024 * 1024 + 10))
    st_big, _, _ = _asgi_request(
        "POST",
        "/entries/audio",
        headers={"Authorization": f"Bearer {token}", "Content-Type": ct},
        raw_body=body,
    )
    assert st_big == 413

    # Third request within 1 minute hits rate limit (limit=2 in test env)
    ct, body = _multipart_audio("ok.webm", "audio/webm", b"tiny-audio")
    st_limit, _, _ = _asgi_request(
        "POST",
        "/entries/audio",
        headers={"Authorization": f"Bearer {token}", "Content-Type": ct},
        raw_body=body,
    )
    assert st_limit == 429
