import hashlib, hmac, json, os, secrets, shutil, sqlite3, time
from pathlib import Path
import re
from uuid import UUID
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import httpx
from pydantic import BaseModel
from . import db, settings, media, service
from .models import Batch
from .tasks import run_job, has_lock

app = FastAPI(title="Clipdesk local pipeline")
PASSWORD = os.getenv("APP_PASSWORD", "")
SECRET = os.getenv("SESSION_SECRET", "")


def signed(payload):
    return hmac.new(SECRET.encode(), str(payload).encode(), hashlib.sha256).hexdigest()


def session_user(cookie):
    try:
        expiry, user_id, mac = cookie.split(".", 2)
        payload = f"{expiry}.{user_id}"
        if int(expiry) <= time.time() or not hmac.compare_digest(mac, signed(payload)):
            return None
        return user_id
    except (ValueError, AttributeError):
        return None


def valid_session(cookie):
    return session_user(cookie) is not None


@app.middleware("http")
async def local_security(request: Request, call_next):
    if request.url.hostname not in ("localhost", "127.0.0.1", "testserver"):
        return JSONResponse({"detail": "Local host only"}, 403)
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        if request.headers.get("origin") not in (settings.ORIGIN, None):
            return JSONResponse({"detail": "Origin not allowed"}, 403)
        if request.headers.get("sec-fetch-site") == "cross-site":
            return JSONResponse({"detail": "Cross-site request blocked"}, 403)
    if request.url.path.startswith("/api/") and request.url.path not in (
        "/api/login",
        "/api/session",
        "/api/config",
        "/api/logout",
    ):
        if not SECRET or (not settings.SUPABASE_ENABLED and not PASSWORD):
            return JSONResponse(
                {"detail": "Run scripts/setup.sh to configure local credentials"}, 503
            )
        user_id = session_user(request.cookies.get("session"))
        if not user_id:
            return JSONResponse({"detail": "Sign in to your local workspace"}, 401)
        request.state.user_id = user_id
    result = await call_next(request)
    result.headers["X-Content-Type-Options"] = "nosniff"
    result.headers["Referrer-Policy"] = "no-referrer"
    result.headers["Cache-Control"] = "no-store"
    return result


@app.exception_handler(ValueError)
async def bad_value(request, exc):
    return JSONResponse({"detail": str(exc)}, 400)


@app.exception_handler(sqlite3.IntegrityError)
async def conflict(request, exc):
    return JSONResponse(
        {"detail": "A batch folder was reserved concurrently. Refresh the plan."},
        409,
    )


class Login(BaseModel):
    password: str | None = None
    access_token: str | None = None


@app.post("/api/login")
def login(body: Login):
    if not SECRET:
        raise HTTPException(503, "Run setup first")
    if settings.SUPABASE_ENABLED:
        if (
            not body.access_token
            or len(body.access_token) > 8192
            or not re.fullmatch(r'[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+', body.access_token)
        ):
            raise HTTPException(401, "Sign in to Supabase first")
        try:
            auth_url = settings.validated_supabase_base_url() + "/auth/v1/user"
            result = httpx.get(
                auth_url,
                headers={
                    "apikey": settings.SUPABASE_PUBLISHABLE_KEY,
                    "Authorization": "Bearer " + body.access_token,
                },
                timeout=httpx.Timeout(8, connect=3),
                follow_redirects=False,
            )
        except ValueError as exc:
            raise HTTPException(503, str(exc)) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(503, "Could not verify the Supabase session") from exc
        if not result.is_success:
            raise HTTPException(401, "Supabase session is invalid or expired")
        try:
            identity = result.json()
            user_id = str(UUID(str(identity.get("id", "")))) if isinstance(identity, dict) else ""
        except (ValueError, AttributeError, TypeError):
            user_id = ""
        if not user_id:
            raise HTTPException(401, "Supabase returned an invalid user identity")
        max_age = 3600
    else:
        if not PASSWORD or not body.password:
            raise HTTPException(503, "Run setup first")
        if not secrets.compare_digest(body.password, PASSWORD):
            raise HTTPException(401, "Incorrect workspace password")
        user_id = "local"
        max_age = 12 * 3600
    expiry = str(int(time.time() + max_age))
    payload = f"{expiry}.{user_id}"
    response = JSONResponse({"ok": True, "user_id": user_id})
    response.set_cookie(
        "session",
        payload + "." + signed(payload),
        httponly=True,
        samesite="strict",
        max_age=max_age,
    )
    return response


@app.get("/api/session")
def session(request: Request):
    user_id = session_user(request.cookies.get("session"))
    return {
        "authenticated": bool(SECRET and user_id),
        "configured": bool(SECRET and (settings.SUPABASE_ENABLED or PASSWORD)),
        "auth_provider": "supabase" if settings.SUPABASE_ENABLED else "local",
        "user_id": user_id,
    }


@app.get("/api/config")
def public_config():
    supabase_url = ""
    if settings.SUPABASE_ENABLED:
        try:
            supabase_url = settings.validated_supabase_base_url()
        except ValueError as exc:
            raise HTTPException(503, str(exc)) from exc
    return {
        "auth_provider": "supabase" if settings.SUPABASE_ENABLED else "local",
        "supabase_url": supabase_url,
        "supabase_publishable_key": (
            settings.SUPABASE_PUBLISHABLE_KEY if settings.SUPABASE_ENABLED else ""
        ),
    }


@app.post("/api/logout")
def logout():
    response = JSONResponse({"ok": True})
    response.delete_cookie("session")
    return response


@app.get("/api/status")
def status():
    broker = False
    try:
        import redis

        broker = bool(
            redis.Redis.from_url(
                settings.REDIS_URL, socket_connect_timeout=0.4, socket_timeout=0.4
            ).ping()
        )
    except Exception:
        pass
    return {
        "ffmpeg": bool(shutil.which("ffmpeg")),
        "ffprobe": bool(shutil.which("ffprobe")),
        "redis": broker,
        "media_root": str(settings.ALLOWED_ROOT),
    }


@app.get("/api/files")
def files(path: str = ""):
    directory = media.local_path(path or str(settings.ALLOWED_ROOT))
    if not directory.is_dir():
        raise ValueError("Not a directory")
    entries = []
    for p in directory.iterdir():
        if p.name.startswith("."):
            continue
        try:
            r = p.resolve()
            if not r.is_relative_to(settings.ALLOWED_ROOT):
                continue
            if r.is_dir() or p.suffix.lower() in (
                ".mp4",
                ".mkv",
                ".mov",
                ".webm",
                ".avi",
                ".m4v",
            ):
                entries.append(
                    {"name": p.name, "path": str(r), "directory": r.is_dir()}
                )
        except OSError:
            continue
    return {
        "path": str(directory),
        "parent": str(directory.parent) if directory != settings.ALLOWED_ROOT else None,
        "entries": sorted(
            entries, key=lambda x: (not x["directory"], x["name"].lower())
        )[:500],
    }


@app.post("/api/preview")
def preview(body: Batch):
    return service.prepare(body)


@app.post("/api/jobs")
def create(body: Batch, request: Request):
    if not body.preview_token:
        raise ValueError("Preview the batch before starting")
    user_id = request.state.user_id
    jid = service.create(body, user_id)
    try:
        run_job.apply_async(args=[jid], retry=False)
    except Exception:
        db.event(
            jid,
            "Broker unavailable; saved job will dispatch when Redis and worker return",
        )
    return db.details(jid, user_id)


@app.get("/api/jobs")
def jobs(request: Request):
    with db.connect() as c:
        return [
            dict(r)
            for r in c.execute(
                "SELECT id,output,state,stage,progress,error,created,mode FROM jobs "
                "WHERE owner_id=? ORDER BY created DESC LIMIT 100",
                (request.state.user_id,),
            )
        ]


@app.get("/api/jobs/{jid}")
def job(jid: str, request: Request):
    return db.details(jid, request.state.user_id)


@app.post("/api/jobs/{jid}/pause")
def pause(jid: str, request: Request):
    r = db.job(jid, request.state.user_id)
    if r["state"] not in ("running", "queued"):
        raise ValueError("Batch is not active")
    db.update(jid, requested="pause")
    if r["state"] == "queued":
        db.update(jid, state="paused", stage="Paused")
    db.event(jid, "⏸️ Batch paused by user")
    return {"ok": True}


@app.post("/api/jobs/{jid}/resume")
def resume(jid: str, request: Request):
    r = db.details(jid, request.state.user_id)
    if has_lock(jid):
        raise ValueError("Worker is still active; wait for it to stop")
    if r["state"] not in ("paused", "failed", "queued", "running", "cancelled"):
        raise ValueError("Batch cannot be resumed")
    db.update(jid, state="queued", requested="", error="", stage="Waiting for worker")
    db.event(jid, "▶️ Batch resumed by user")
    try:
        run_job.apply_async(args=[jid], retry=False)
    except Exception:
        pass
    return {"ok": True}


@app.post("/api/jobs/{jid}/cancel")
def cancel(jid: str, request: Request):
    db.job(jid, request.state.user_id)
    db.update(jid, requested="cancel")
    if not has_lock(jid):
        db.update(jid, state="cancelled", stage="Pending work cancelled")
    db.event(jid, "🛑 Pending work cancelled by user")
    return {"ok": True}


@app.delete("/api/jobs/{jid}")
def delete_job(jid: str, request: Request):
    user_id = request.state.user_id
    job = db.job(jid, user_id)
    db.update(jid, requested="cancel")
    output = Path(job["output"])
    if output.exists():
        marker = output / ".clipdesk-job"
        if marker.is_file() and marker.read_text() == jid:
            shutil.rmtree(output, ignore_errors=True)

    with db.connect() as c:
        c.execute("DELETE FROM events WHERE job_id=?", (jid,))
        has_legacy_publications = c.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='publications'"
        ).fetchone()
        if has_legacy_publications:
            c.execute("DELETE FROM publications WHERE job_id=?", (jid,))
        c.execute("DELETE FROM clips WHERE job_id=?", (jid,))
        c.execute("DELETE FROM jobs WHERE id=? AND owner_id=?", (jid, user_id))
    return {"ok": True}


@app.get("/api/clips/{cid}")
def clip(cid: str, request: Request):
    with db.connect() as c:
        row = c.execute(
            "SELECT clips.* FROM clips JOIN jobs ON jobs.id=clips.job_id "
            "WHERE clips.id=? AND jobs.owner_id=?",
            (cid, request.state.user_id),
        ).fetchone()
    if not row or row["state"] != "ready":
        raise HTTPException(404, "Clip not ready")
    return FileResponse(media.local_path(row["path"]), media_type="video/mp4")


@app.get("/api/jobs/{jid}/handoff")
def handoff(jid: str, request: Request):
    job = db.details(jid, request.state.user_id)
    output = media.local_path(job["output"], False)
    marker = output / ".clipdesk-job"
    manifest = output / "handoff.json"
    if not marker.is_file() or marker.read_text() != jid or not manifest.is_file():
        raise HTTPException(404, "Handoff manifest is not ready")
    return FileResponse(manifest, media_type="application/json", filename="handoff.json")


WEB = settings.ROOT / "web" / "dist"
if WEB.exists():
    @app.get("/create/")
    @app.get("/batches/")
    @app.get("/connections/")
    def ui_trailing_slash(request: Request):
        from fastapi.responses import RedirectResponse

        target = request.url.path.rstrip("/")
        if request.url.query:
            target += "?" + request.url.query
        return RedirectResponse(target, status_code=307)

    # Client-side pages must serve the React entry point on direct navigation.
    @app.get("/create")
    @app.get("/batches")
    @app.get("/connections")
    def ui_route():
        return FileResponse(WEB / "index.html")

    app.mount("/", StaticFiles(directory=WEB, html=True), name="web")
else:

    @app.get("/")
    def missing_build():
        return {"message": "Build the UI: cd web && npm ci && npm run build"}
