"""
security.py

Zero-dependency security primitives using Python's standard library:
  - Password hashing with scrypt + random per-user salt + constant-time compare
  - HS256 JWT creation and verification (Bearer tokens)
  - Constant-time admin API key verification
  - Thread-safe in-memory sliding-window rate limiter
  - Single-use patient consent code generation and hashing
"""

import base64
import hashlib
import hmac
import json
import logging
import os
import secrets
import threading
import time
from collections import defaultdict, deque
from typing import Optional

from fastapi import Depends, Header, HTTPException, Request

logger = logging.getLogger(__name__)

# ─── Configuration ────────────────────────────────────────────────────────────

_RAW_JWT_SECRET = os.getenv("JWT_SECRET", "").strip()
if not _RAW_JWT_SECRET:
    # Ephemeral secret for local dev only — tokens reset on server restart.
    # Always set a strong random JWT_SECRET in .env / production!
    logger.warning(
        "JWT_SECRET is not set; using an ephemeral secret. "
        "Set JWT_SECRET in your environment so sessions survive restarts."
    )
    JWT_SECRET = secrets.token_urlsafe(48)
else:
    JWT_SECRET = _RAW_JWT_SECRET

ACCESS_TOKEN_EXPIRE_SECONDS = int(os.getenv("ACCESS_TOKEN_EXPIRE_SECONDS", str(60 * 60 * 24)))  # 24h
ADMIN_API_KEY = os.getenv("ADMIN_API_KEY", "").strip()
ENABLE_DEBUG_ROUTES = os.getenv("ENABLE_DEBUG_ROUTES", "false").lower() in ("1", "true", "yes")
CONSENT_CODE_EXPIRE_HOURS = int(os.getenv("CONSENT_CODE_EXPIRE_HOURS", "24"))


# ─── Password Hashing (scrypt) ────────────────────────────────────────────────

_SCRYPT_N = 16384
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    salt_b64 = base64.b64encode(salt).decode("ascii")
    digest_b64 = base64.b64encode(digest).decode("ascii")
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${salt_b64}${digest_b64}"


def verify_password(password: str, stored_hash: Optional[str]) -> bool:
    if not stored_hash or not password:
        return False
    try:
        scheme, n_str, r_str, p_str, salt_b64, digest_b64 = stored_hash.split("$")
        if scheme != "scrypt":
            return False
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(digest_b64)
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_str),
            r=int(r_str),
            p=int(p_str),
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


# ─── HS256 JWT Tokens ─────────────────────────────────────────────────────────

def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def create_access_token(user_id: str, role: str, expires_in: int = ACCESS_TOKEN_EXPIRE_SECONDS) -> str:
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {
        "sub": user_id,
        "role": role,
        "iat": now,
        "exp": now + expires_in,
    }
    header_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    sig = hmac.new(JWT_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{header_b64}.{payload_b64}.{_b64url_encode(sig)}"


def decode_access_token(token: str) -> dict:
    parts = token.split(".")
    if len(parts) != 3:
        raise HTTPException(status_code=401, detail="Invalid authentication token.")
    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64))
        if header.get("alg") != "HS256":
            raise HTTPException(status_code=401, detail="Unsupported token algorithm.")
        signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
        expected_sig = hmac.new(JWT_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest()
        actual_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, actual_sig):
            raise HTTPException(status_code=401, detail="Invalid token signature.")
        payload = json.loads(_b64url_decode(payload_b64))
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid authentication token.")

    exp = payload.get("exp")
    if not isinstance(exp, (int, float)) or time.time() >= exp:
        raise HTTPException(status_code=401, detail="Authentication token has expired.")

    if not payload.get("sub") or not payload.get("role"):
        raise HTTPException(status_code=401, detail="Malformed authentication token.")

    return payload


# ─── Consent Invite Codes ─────────────────────────────────────────────────────

_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # excludes confusing 0/O/1/I


def generate_consent_code(length: int = 8) -> str:
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(length))


def hash_consent_code(code: str) -> str:
    normalized = code.strip().upper().replace("-", "").replace(" ", "")
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


# ─── Admin / Debug Route Protection ──────────────────────────────────────────

def verify_admin_key(x_admin_key: Optional[str]) -> bool:
    if not ADMIN_API_KEY or not x_admin_key:
        return False
    return hmac.compare_digest(x_admin_key.encode("utf-8"), ADMIN_API_KEY.encode("utf-8"))


def require_debug_admin(x_admin_key: Optional[str] = Header(default=None, alias="X-Admin-Key")) -> None:
    if not ENABLE_DEBUG_ROUTES:
        raise HTTPException(status_code=404, detail="Not found")
    if not verify_admin_key(x_admin_key):
        raise HTTPException(status_code=403, detail="Valid admin API key required.")


# ─── FastAPI Auth Dependencies ────────────────────────────────────────────────

def get_current_user(authorization: Optional[str] = Header(default=None)) -> dict:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=401,
            detail="Authentication required. Provide Authorization: Bearer <token>.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    token = authorization[7:].strip()
    payload = decode_access_token(token)

    from app import database

    acc = database.get_account(payload["sub"])
    if not acc:
        raise HTTPException(status_code=401, detail="Account no longer exists.")
    return acc


def require_self(user_id: str, current_user: dict) -> dict:
    if current_user["user_id"] != user_id:
        raise HTTPException(status_code=403, detail="You do not have access to this account's data.")
    return current_user


def require_therapist_self(therapist_id: str, current_user: dict) -> dict:
    if current_user["role"] != "therapist":
        raise HTTPException(status_code=403, detail="Therapist account required.")
    if current_user["user_id"] != therapist_id:
        raise HTTPException(status_code=403, detail="You do not have access to this therapist account.")
    return current_user


# ─── Rate Limiter (In-Memory Sliding Window) ──────────────────────────────────

class SlidingWindowRateLimiter:
    """Simple per-key sliding-window rate limiter.
    For multi-worker/production deployments, enforce limits at your reverse proxy or Redis."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str, max_requests: int, window_seconds: int = 60) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            dq = self._hits[key]
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= max_requests:
                retry_after = max(1, int(window_seconds - (now - dq[0])))
                raise HTTPException(
                    status_code=429,
                    detail="Too many requests. Please wait a moment and try again.",
                    headers={"Retry-After": str(retry_after)},
                )
            dq.append(now)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


rate_limiter = SlidingWindowRateLimiter()


def client_ip(request: Request) -> str:
    # Only trust direct client host unless behind a configured reverse proxy.
    return request.client.host if request.client else "unknown"
