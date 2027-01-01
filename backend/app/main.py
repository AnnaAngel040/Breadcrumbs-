"""
main.py

FastAPI app. Run with:
    uvicorn app.main:app --reload --port 8000

Auth & Accounts:
  POST   /accounts                                       register patient or therapist (returns JWT)
  POST   /auth/login                                     sign in with user_id + password (returns JWT)
  GET    /auth/me                                        current authenticated account
  GET    /accounts/{user_id}                             own account info (auth + owner)

Patient endpoints (Bearer token + owner only):
  POST   /entries/audio                                  audio diary (validated + rate-limited)
  POST   /entries/text                                   text diary entry (rate-limited)
  GET    /users/{user_id}/overview                       gentle wellness check-in (NO clinical scores)
  GET    /users/{user_id}/entries                        own diary entries (Calendar view)
  GET    /users/{user_id}/therapists/{category}          matched therapist list
  DELETE /users/{user_id}/entries                        right-to-delete
  POST   /users/{user_id}/consent-codes                  generate single-use therapist consent code
  GET    /users/{user_id}/consents                       list linked therapists
  POST   /users/{user_id}/therapists/{therapist_id}/link patient directly grants consent to therapist
  DELETE /users/{user_id}/therapists/{therapist_id}/link patient revokes therapist access

Therapist portal (Bearer token + therapist role + owner only):
  POST   /therapists/{therapist_id}/profile
  GET    /therapists/{therapist_id}/profile
  POST   /therapists/{therapist_id}/patients/{patient_id}           requires valid consent_code
  GET    /therapists/{therapist_id}/patients
  GET    /therapists/{therapist_id}/patients/{patient_id}/report    linked only
  GET    /therapists/{therapist_id}/patients/{patient_id}/entries   linked only

Dev / Admin (disabled by default — requires ENABLE_DEBUG_ROUTES=true + X-Admin-Key):
  GET    /users/{user_id}/report
  GET    /users/{user_id}/threads
  GET    /admin/users

Public:
  GET    /health
"""

import logging
import os
import tempfile
from datetime import datetime, timedelta, timezone
from typing import Optional

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from app import database, pipeline, report as report_module, transcription
from app.matching import match_therapists
from app.schemas import (
    AccountOut,
    AuthOut,
    ConsentCodeOut,
    CreateAccountIn,
    EntryOut,
    LinkPatientIn,
    LoginIn,
    PatientOverviewOut,
    PatientSummaryOut,
    ReportOut,
    TextEntryIn,
    TherapistOut,
    TherapistProfileIn,
    TherapistProfileOut,
    ThreadOut,
)
from app.security import (
    CONSENT_CODE_EXPIRE_HOURS,
    client_ip,
    create_access_token,
    generate_consent_code,
    get_current_user,
    hash_consent_code,
    hash_password,
    rate_limiter,
    require_debug_admin,
    require_self,
    require_therapist_self,
    verify_password,
)
from app.severity import severity_for_thread
from app.threading_logic import build_threads
from app.trends import compute_time_decay_stress, compute_trend

logger = logging.getLogger(__name__)

# ─── Environment & Security Config ────────────────────────────────────────────

IS_PRODUCTION = os.getenv("ENV", "development").strip().lower() == "production"

_DEFAULT_ORIGINS = (
    "http://localhost:5173,"
    "http://127.0.0.1:5173,"
    "http://localhost:4173,"
    "http://127.0.0.1:4173"
)
ALLOWED_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in os.getenv("ALLOWED_ORIGINS", _DEFAULT_ORIGINS).split(",")
    if origin.strip()
]

ALLOWED_AUDIO_EXTENSIONS = {".webm", ".mp4", ".m4a", ".ogg", ".wav"}
ALLOWED_AUDIO_CONTENT_TYPES = {
    "audio/webm",
    "video/webm",
    "audio/mp4",
    "audio/x-m4a",
    "audio/m4a",
    "audio/ogg",
    "audio/wav",
    "audio/x-wav",
    "audio/wave",
    "application/octet-stream",
}
MAX_AUDIO_UPLOAD_BYTES = int(float(os.getenv("MAX_AUDIO_UPLOAD_MB", "10")) * 1024 * 1024)
AUDIO_CHUNK_SIZE = 64 * 1024

AUDIO_RATE_LIMIT_PER_MIN = int(os.getenv("AUDIO_RATE_LIMIT_PER_MINUTE", "6"))
TEXT_RATE_LIMIT_PER_MIN = int(os.getenv("TEXT_RATE_LIMIT_PER_MINUTE", "30"))
AUTH_RATE_LIMIT_PER_MIN = int(os.getenv("AUTH_RATE_LIMIT_PER_MINUTE", "10"))


app = FastAPI(
    title="Breadcrumbs - Stress Tracking Backend",
    docs_url=None if IS_PRODUCTION else "/docs",
    redoc_url=None if IS_PRODUCTION else "/redoc",
    openapi_url=None if IS_PRODUCTION else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Admin-Key"],
)


@app.on_event("startup")
def on_startup():
    database.init_db()
    if not pipeline.is_mock_transcription():
        try:
            transcription.preload_whisper_model()
        except Exception as e:
            logger.warning("Whisper preload skipped on startup: %s", e)


# --- Health -------------------------------------------------------------------

@app.get("/health")
def health():
    return {"status": "ok"}


# --- Accounts & Auth ----------------------------------------------------------

@app.post("/accounts", response_model=AuthOut, status_code=201)
def register_account(payload: CreateAccountIn, request: Request):
    """Create a new patient or therapist account with a hashed password and return a JWT."""
    rate_limiter.check(f"register:{client_ip(request)}", AUTH_RATE_LIMIT_PER_MIN, 60)

    existing = database.get_account(payload.user_id)
    if existing:
        raise HTTPException(status_code=409, detail="user_id already registered")

    pw_hash = hash_password(payload.password)
    account = database.create_account(
        user_id=payload.user_id,
        display_name=payload.display_name.strip(),
        role=payload.role,
        email=payload.email.strip() if payload.email else None,
        password_hash=pw_hash,
    )
    token = create_access_token(account["user_id"], account["role"])
    return {"access_token": token, "token_type": "bearer", "account": account}


@app.post("/auth/login", response_model=AuthOut)
def login(payload: LoginIn, request: Request):
    """Verify credentials and return a signed Bearer JWT."""
    rate_limiter.check(f"login:{client_ip(request)}", AUTH_RATE_LIMIT_PER_MIN, 60)

    record = database.get_account_with_password(payload.user_id.strip())
    if not record or not verify_password(payload.password, record.get("password_hash")):
        # Generic error avoids leaking whether a user_id exists.
        raise HTTPException(status_code=401, detail="Invalid user ID or password.")

    account = {
        "user_id": record["user_id"],
        "display_name": record["display_name"],
        "role": record["role"],
        "email": record.get("email"),
        "created_at": record["created_at"],
    }
    token = create_access_token(account["user_id"], account["role"])
    return {"access_token": token, "token_type": "bearer", "account": account}


@app.get("/auth/me", response_model=AccountOut)
def get_me(current_user: dict = Depends(get_current_user)):
    return current_user


@app.get("/accounts/{user_id}", response_model=AccountOut)
def get_account(user_id: str, current_user: dict = Depends(get_current_user)):
    require_self(user_id, current_user)
    return current_user


# --- Diary entry ingestion ----------------------------------------------------

@app.post("/entries/audio", response_model=EntryOut)
async def create_audio_entry(
    request: Request,
    audio: UploadFile = File(...),
    user_id: Optional[str] = Form(default=None),  # accepted for client compatibility, ignored
    current_user: dict = Depends(get_current_user),
):
    owner_id = current_user["user_id"]
    rate_limiter.check(f"audio:{owner_id}:{client_ip(request)}", AUDIO_RATE_LIMIT_PER_MIN, 60)

    filename = audio.filename or ""
    suffix = os.path.splitext(filename)[1].lower()
    if suffix not in ALLOWED_AUDIO_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported audio format. Allowed: {', '.join(sorted(ALLOWED_AUDIO_EXTENSIONS))}",
        )

    content_type = (audio.content_type or "").split(";")[0].strip().lower()
    if content_type and content_type not in ALLOWED_AUDIO_CONTENT_TYPES:
        raise HTTPException(
            status_code=400,
            detail="Unsupported audio content type.",
        )

    total_bytes = 0
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp_path = tmp.name
            while True:
                chunk = await audio.read(AUDIO_CHUNK_SIZE)
                if not chunk:
                    break
                total_bytes += len(chunk)
                if total_bytes > MAX_AUDIO_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f"Audio file exceeds maximum size of {MAX_AUDIO_UPLOAD_BYTES // (1024 * 1024)} MB.",
                    )
                tmp.write(chunk)

        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")

        entry = pipeline.process_audio_entry(owner_id, tmp_path)
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception:
        logger.exception("Audio pipeline failed for user_id=%s", owner_id)
        raise HTTPException(status_code=502, detail="Unable to process audio entry right now.")
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.remove(tmp_path)
    return entry


@app.post("/entries/text", response_model=EntryOut)
def create_text_entry(
    payload: TextEntryIn,
    request: Request,
    current_user: dict = Depends(get_current_user),
):
    owner_id = current_user["user_id"]
    rate_limiter.check(f"text:{owner_id}:{client_ip(request)}", TEXT_RATE_LIMIT_PER_MIN, 60)

    try:
        entry = pipeline.process_text_entry(owner_id, payload.transcript)
    except Exception:
        logger.exception("Text pipeline failed for user_id=%s", owner_id)
        raise HTTPException(status_code=502, detail="Unable to process text entry right now.")
    return entry


# --- Patient-facing views (auth + owner only) ---------------------------------

@app.get("/users/{user_id}/overview", response_model=PatientOverviewOut)
def get_patient_overview(user_id: str, current_user: dict = Depends(get_current_user)):
    """
    Gentle wellness check-in for the patient dashboard.
    Returns plain-language labels only — no raw scores or clinical severity.
    """
    require_self(user_id, current_user)
    return report_module.build_patient_overview(user_id)


@app.get("/users/{user_id}/entries", response_model=list[EntryOut])
def list_own_entries(user_id: str, current_user: dict = Depends(get_current_user)):
    """Returns only the authenticated owner's diary entries (used by the Calendar view)."""
    require_self(user_id, current_user)
    return database.get_entries_for_user(user_id)


@app.get("/users/{user_id}/therapists/{category}", response_model=list[TherapistOut])
def get_therapists(
    user_id: str,
    category: str,
    preferred_mode: str = "any",
    gender: Optional[str] = None,
    sliding_scale: Optional[bool] = None,
    insurance: Optional[str] = None,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    max_distance_km: float = 50.0,
    current_user: dict = Depends(get_current_user),
):
    """Recommends therapists for a stressor category for the authenticated user."""
    require_self(user_id, current_user)
    report = report_module.build_report(user_id)
    severity = report["overall_severity"]
    return match_therapists(
        top_category=category,
        severity=severity,
        preferred_mode=preferred_mode,
        gender=gender,
        sliding_scale=sliding_scale,
        insurance=insurance,
        user_lat=lat,
        user_lng=lng,
        max_distance_km=max_distance_km,
    )


@app.delete("/users/{user_id}/entries")
def delete_user_data(user_id: str, current_user: dict = Depends(get_current_user)):
    """Right-to-delete: permanently removes all diary entries for the authenticated user."""
    require_self(user_id, current_user)
    deleted = database.delete_entries_for_user(user_id)
    if deleted == 0:
        raise HTTPException(status_code=404, detail="No data found for this user_id")
    return {"user_id": user_id, "entries_deleted": deleted}


# --- Patient consent management -----------------------------------------------

@app.post("/users/{user_id}/consent-codes", response_model=ConsentCodeOut, status_code=201)
def create_patient_consent_code(user_id: str, current_user: dict = Depends(get_current_user)):
    """Patient generates a single-use invite code to authorize a therapist to link."""
    require_self(user_id, current_user)
    if current_user["role"] != "patient":
        raise HTTPException(status_code=403, detail="Only patient accounts can generate consent codes.")

    plain_code = generate_consent_code(8)
    code_hash = hash_consent_code(plain_code)
    expires_at = (datetime.now(timezone.utc) + timedelta(hours=CONSENT_CODE_EXPIRE_HOURS)).isoformat()
    database.create_consent_invite(code_hash=code_hash, patient_id=user_id, expires_at=expires_at)
    return {
        "consent_code": plain_code,
        "patient_id": user_id,
        "expires_at": expires_at,
    }


@app.get("/users/{user_id}/consents")
def list_patient_consents(user_id: str, current_user: dict = Depends(get_current_user)):
    """Patient lists therapists currently authorized to view their reports."""
    require_self(user_id, current_user)
    return database.get_therapists_for_patient(user_id)


@app.post("/users/{user_id}/therapists/{therapist_id}/link", status_code=201)
def patient_grant_consent(
    user_id: str,
    therapist_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Patient directly authorizes a registered therapist to access their reports."""
    require_self(user_id, current_user)
    if current_user["role"] != "patient":
        raise HTTPException(status_code=403, detail="Only patient accounts can grant consent.")
    therapist = database.get_account(therapist_id)
    if not therapist or therapist["role"] != "therapist":
        raise HTTPException(status_code=404, detail="Registered therapist account not found.")
    return database.link_therapist_patient(therapist_id, user_id)


@app.delete("/users/{user_id}/therapists/{therapist_id}/link")
def patient_revoke_consent(
    user_id: str,
    therapist_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Patient revokes a therapist's access to their clinical reports and entries."""
    require_self(user_id, current_user)
    removed = database.unlink_therapist_patient(therapist_id, user_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Link not found.")
    return {"patient_id": user_id, "therapist_id": therapist_id, "revoked": True}


# --- Therapist portal helpers -------------------------------------------------

def _require_linked(therapist_id: str, patient_id: str) -> None:
    patients = database.get_patients_for_therapist(therapist_id)
    if patient_id not in {p["patient_id"] for p in patients}:
        raise HTTPException(status_code=403, detail="This patient is not linked to your account.")


# --- Therapist portal routes --------------------------------------------------

@app.post("/therapists/{therapist_id}/profile", response_model=TherapistProfileOut, status_code=201)
def create_therapist_profile(
    therapist_id: str,
    payload: TherapistProfileIn,
    current_user: dict = Depends(get_current_user),
):
    """Therapist creates/updates their own professional profile."""
    acc = require_therapist_self(therapist_id, current_user)
    profile = database.upsert_therapist_profile(
        therapist_id=therapist_id,
        specialty=payload.specialty,
        tier=payload.tier,
        modes=payload.modes,
        address=payload.address,
        city=payload.city,
        lat=payload.lat,
        lng=payload.lng,
        rating=payload.rating,
    )
    profile["display_name"] = acc.get("display_name")
    return profile


@app.get("/therapists/{therapist_id}/profile", response_model=TherapistProfileOut)
def get_therapist_profile(therapist_id: str, current_user: dict = Depends(get_current_user)):
    profile = database.get_therapist_profile(therapist_id)
    if not profile:
        raise HTTPException(status_code=404, detail="Therapist profile not found.")
    acc = database.get_account(therapist_id)
    profile["display_name"] = acc.get("display_name") if acc else None
    return profile


@app.post("/therapists/{therapist_id}/patients/{patient_id}", status_code=201)
def link_patient(
    therapist_id: str,
    patient_id: str,
    payload: LinkPatientIn,
    current_user: dict = Depends(get_current_user),
):
    """Link a patient to a therapist ONLY with a valid, unexpired, single-use patient consent code."""
    require_therapist_self(therapist_id, current_user)

    code_hash = hash_consent_code(payload.consent_code)
    consumed = database.consume_consent_invite(
        code_hash=code_hash,
        patient_id=patient_id,
        therapist_id=therapist_id,
    )
    if not consumed:
        raise HTTPException(
            status_code=403,
            detail="Invalid, expired, or already-used patient consent code.",
        )

    return database.link_therapist_patient(therapist_id, patient_id)


@app.get("/therapists/{therapist_id}/patients", response_model=list[PatientSummaryOut])
def list_patients(therapist_id: str, current_user: dict = Depends(get_current_user)):
    """Triage view: all consented patients with severity, decay score, stressor count."""
    require_therapist_self(therapist_id, current_user)
    patients = database.get_patients_for_therapist(therapist_id)
    summaries = []
    for p in patients:
        pid = p["patient_id"]
        rep = report_module.build_report(pid)
        summaries.append({
            "patient_id": pid,
            "display_name": p.get("display_name"),
            "linked_at": p["linked_at"],
            "overall_severity": rep["overall_severity"],
            "overall_decay_score": rep.get("overall_decay_score"),
            "active_stressor_count": len(rep["stressors"]),
            "entry_count": sum(s["entry_count"] for s in rep["stressors"]),
        })
    return summaries


@app.get("/therapists/{therapist_id}/patients/{patient_id}/report", response_model=ReportOut)
def get_patient_full_report(
    therapist_id: str,
    patient_id: str,
    period: str = "last 14 days",
    current_user: dict = Depends(get_current_user),
):
    """Full clinical report — accessible ONLY to the linked therapist."""
    require_therapist_self(therapist_id, current_user)
    _require_linked(therapist_id, patient_id)
    return report_module.build_report(patient_id, period_label=period, similarity_fn=None)


@app.get("/therapists/{therapist_id}/patients/{patient_id}/entries", response_model=list[EntryOut])
def get_patient_entries(
    therapist_id: str,
    patient_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Raw diary entries for a patient — accessible ONLY to the linked therapist."""
    require_therapist_self(therapist_id, current_user)
    _require_linked(therapist_id, patient_id)
    return database.get_entries_for_user(patient_id)


# --- Debug / Admin (disabled by default; require ENABLE_DEBUG_ROUTES=true + X-Admin-Key) ---

@app.get("/users/{user_id}/report", response_model=ReportOut, dependencies=[Depends(require_debug_admin)])
def get_report_debug(user_id: str, period: str = "last 14 days"):
    """Admin/debug report endpoint. Disabled unless ENABLE_DEBUG_ROUTES=true and valid X-Admin-Key."""
    return report_module.build_report(user_id, period_label=period, similarity_fn=None)


@app.get("/users/{user_id}/threads", response_model=list[ThreadOut], dependencies=[Depends(require_debug_admin)])
def list_threads_debug(user_id: str):
    """Admin/debug thread endpoint. Disabled unless ENABLE_DEBUG_ROUTES=true and valid X-Admin-Key."""
    entries = database.get_entries_for_user(user_id)
    if not entries:
        return []
    threads = build_threads(entries, similarity_fn=None)
    num_active = len(threads)
    out = []
    for category, thread_entries in threads.items():
        trend = compute_trend(thread_entries)
        severity = severity_for_thread(thread_entries, trend, num_active)
        sorted_thread = sorted(thread_entries, key=lambda e: e["date"])
        latest_entry = sorted_thread[-1]
        current_decay_score = compute_time_decay_stress(thread_entries)
        recent_triggers: list[str] = []
        for e in reversed(sorted_thread):
            r = e.get("reason")
            if r and r not in recent_triggers:
                recent_triggers.append(r)
            if len(recent_triggers) >= 3:
                break
        out.append({
            "category": category,
            "trend": trend,
            "severity": severity,
            "entry_count": len(thread_entries),
            "latest_score": latest_entry["stress_score"],
            "current_decay_score": current_decay_score,
            "active_stressor_count": num_active,
            "latest_reason": latest_entry.get("reason"),
            "recent_triggers": recent_triggers,
        })
    return out


@app.get("/admin/users", dependencies=[Depends(require_debug_admin)])
def list_users():
    """Admin/debug user list. Disabled unless ENABLE_DEBUG_ROUTES=true and valid X-Admin-Key."""
    return {"user_ids": database.get_all_user_ids()}
