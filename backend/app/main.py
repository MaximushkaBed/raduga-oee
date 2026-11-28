from __future__ import annotations

import uuid

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .api import router
from .config import get_settings

app = FastAPI(title="Радуга OEE", version="0.1.0", docs_url="/api/docs", openapi_url="/api/openapi.json")
app.include_router(router)


def _error(status: int, code: str, message: str, details=None):
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message, "details": details or {}}, "request_id": uuid.uuid4().hex})


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    d = exc.detail if isinstance(exc.detail, dict) else {"code": "error", "message": str(exc.detail)}
    return _error(exc.status_code, d.get("code", "error"), d.get("message", ""), d.get("details"))


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    return _error(422, "validation_error", "Некорректный запрос.", {"fields": [".".join(map(str, e["loc"])) for e in exc.errors()]})


@app.get("/api/health")
def health():
    return {"ok": True}


# Собранный frontend отдаётся тем же сервером (одна точка для демо-веба).
_dist = get_settings().frontend_dist
if (_dist / "index.html").exists():
    app.mount("/assets", StaticFiles(directory=_dist / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, {"code": "not_found", "message": "Маршрут не найден."})
        candidate = (_dist / path).resolve()
        if path and candidate.is_relative_to(_dist.resolve()) and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(_dist / "index.html")
