import csv
import hashlib
import secrets
import uuid
from contextlib import asynccontextmanager
from typing import Annotated, Literal

from fastapi import (
    Cookie,
    Depends,
    FastAPI,
    File,
    Header,
    HTTPException,
    Query,
    Response,
    UploadFile,
)
from fastapi.staticfiles import StaticFiles
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from .episodes import slowdown_episodes
from .production import duration, evidence, facts, parse
from .store import ROOT, connect, matches, migrate


@asynccontextmanager
async def lifespan(app):
    migrate()
    yield


app = FastAPI(title="Радуга OEE", lifespan=lifespan)
BASE = "/api/v1"
SOURCE = "training-01"


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def db():
    with connect() as conn:
        yield conn


DB = Annotated[object, Depends(db, scope="function")]


def member(conn: DB, session: str = Cookie(default="")):
    row = conn.execute(
        """SELECT m.username,m.display_name,m.role,m.organization_id,m.machines FROM members m
                       JOIN sessions s USING(username) WHERE s.token=%s AND s.expires>now()""",
        (digest(session),),
    ).fetchone()
    if not row:
        raise HTTPException(401, "Войдите в систему")
    return row


User = Annotated[dict, Depends(member)]


class Login(BaseModel):
    username: str = Field(max_length=120)
    password: str = Field(max_length=1024)


@app.post(BASE + "/login")
def login(body: Login, response: Response, conn: DB):
    row = conn.execute(
        "SELECT password_hash FROM members WHERE username=%s", (body.username,)
    ).fetchone()
    if not row or not matches(body.password, row["password_hash"]):
        raise HTTPException(401, "Проверьте имя и пароль")
    token = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO sessions VALUES (%s,%s,now()+interval '8 hours')",
        (digest(token), body.username),
    )
    response.set_cookie(
        "session", token, httponly=True, samesite="strict", max_age=28800
    )
    return {"username": body.username}


@app.post(BASE + "/logout")
def logout(response: Response, conn: DB, session: str = Cookie(default="")):
    conn.execute("DELETE FROM sessions WHERE token=%s", (digest(session),))
    response.delete_cookie("session")
    return {"ok": True}


@app.get(BASE + "/me")
def me(user: User):
    return user


def require_reader(user):
    if user["role"] not in {
        "master",
        "manager",
        "operator",
        "analyst",
        "quality",
        "maintenance",
        "viewer",
    }:
        raise HTTPException(403, "Требуется производственный доступ")


def require_master(user):
    if user["role"] != "master":
        raise HTTPException(403, "Требуется роль мастера")


def preview(files, conn, user):
    require_master(user)
    try:
        groups = parse(files, user["machines"])
    except (ValueError, csv.Error, OverflowError) as exc:
        raise HTTPException(422, str(exc)) from exc
    batch = uuid.uuid4()
    conn.execute(
        "INSERT INTO batches VALUES (%s,%s,%s,%s)",
        (batch, user["username"], user["organization_id"], Jsonb(groups)),
    )
    return {
        "id": batch,
        "shifts": [g["shifts"][0]["shift_id"] for g in groups],
        "cycles": sum(len(g["cycles"]) for g in groups),
    }


@app.post(BASE + "/imports/preview")
def upload(files: Annotated[list[UploadFile], File()], conn: DB, user: User):
    require_master(user)
    if len(files) != 7 or any((f.size or 0) > 8_000_000 for f in files):
        raise HTTPException(422, "Выберите один набор из семи CSV до 8 МБ каждый")
    return preview({f.filename: f.file.read() for f in files}, conn, user)


@app.post(BASE + "/imports/sample/{dataset}")
def sample(dataset: Literal["basic", "advanced"], conn: DB, user: User):
    path = (
        ROOT
        / "materials/data/participant"
        / ("basic/S01" if dataset == "basic" else "advanced")
    )
    return preview({f.name: f.read_bytes() for f in path.glob("*.csv")}, conn, user)


@app.post(BASE + "/imports/{batch}/commit")
def commit(batch: uuid.UUID, conn: DB, user: User):
    require_master(user)
    row = conn.execute(
        "SELECT payload FROM batches WHERE id=%s AND username=%s AND organization_id=%s",
        (batch, user["username"], user["organization_id"]),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Импорт не найден")
    ids = []
    for g in row["payload"]:
        s = g["shifts"][0]
        if s["machine_id"] not in user["machines"]:
            raise HTTPException(403, "Станок вне области")
        key = (user["organization_id"], SOURCE, s["machine_id"], s["shift_id"])
        conn.execute(
            "INSERT INTO shifts(organization_id,source,machine,code,payload) VALUES(%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING",
            (*key, Jsonb(g)),
        )
        saved = conn.execute(
            "SELECT id,payload=%s AS same FROM shifts WHERE (organization_id,source,machine,code)=(%s,%s,%s,%s)",
            (Jsonb(g), *key),
        ).fetchone()
        if not saved["same"]:
            raise HTTPException(409, "Для этой смены уже загружены другие данные")
        ids.append(saved["id"])
    return {"ids": ids}


@app.get(BASE + "/shifts")
def shifts(conn: DB, user: User):
    require_reader(user)
    scope = (user["organization_id"], user["machines"], SOURCE)
    rows = conn.execute(
        """SELECT id,code,machine,payload->'shifts' AS shifts,payload->'states' AS states,
                  payload->'quality' AS quality,jsonb_array_length(payload->'cycles') AS cycle_count
           FROM shifts WHERE organization_id=%s AND machine=ANY(%s) AND source=%s ORDER BY code,machine""",
        scope,
    ).fetchall()
    latest = conn.execute(
        """SELECT DISTINCT ON (d.shift_id,d.event) d.shift_id,d.event,d.category
           FROM decisions d JOIN shifts s ON d.shift_id=s.id
           WHERE s.organization_id=%s AND s.machine=ANY(%s) AND s.source=%s
           ORDER BY d.shift_id,d.event,d.revision DESC""",
        scope,
    ).fetchall()
    decisions = {(r["shift_id"], r["event"]): r["category"] for r in latest}
    result = []
    for row in rows:
        shift = row["shifts"][0]
        stops = [
            {
                **st,
                "category": decisions.get((row["id"], st["record_id"])),
                "seconds": duration(st),
            }
            for st in row["states"]
            if st["state"] == "STOP"
        ]
        result.append(
            {k: row[k] for k in ("id", "machine", "code", "cycle_count")}
            | {
                "start": shift["start"],
                "end": shift["end"],
                "product": shift["product"],
                "target": shift["target_good"],
                "metrics": facts(row),
                "stops": stops,
            }
        )
    return result


def shift_group(conn, user, sid, lock=False):
    require_reader(user)
    row = conn.execute(
        "SELECT payload FROM shifts WHERE id=%s AND organization_id=%s AND machine=ANY(%s) AND source=%s"
        + (" FOR UPDATE" if lock else ""),
        (sid, user["organization_id"], user["machines"], SOURCE),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Смена не найдена")
    return row["payload"]


@app.get(BASE + "/sources/records")
def record_counts(conn: DB, user: User):
    require_reader(user)
    return conn.execute(
        """
        SELECT entry.key AS kind, sum(jsonb_array_length(entry.value))::bigint AS count
        FROM shifts s CROSS JOIN LATERAL jsonb_each(s.payload) AS entry
        WHERE organization_id=%s AND machine=ANY(%s) AND source=%s GROUP BY entry.key ORDER BY entry.key
    """,
        (user["organization_id"], user["machines"], SOURCE),
    ).fetchall()


@app.get(BASE + "/shifts/{sid}/records/{kind}")
def raw_records(
    sid: int,
    kind: Literal[
        "shifts", "states", "cycles", "messages", "notes", "quality", "planned_breaks"
    ],
    conn: DB,
    user: User,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
):
    records = shift_group(conn, user, sid)[kind]
    return {"total": len(records), "records": records[offset : offset + limit]}


def stop_for(group, event):
    for row in group["states"]:
        if row["state"] == "STOP" and row["record_id"] == event:
            return row
    raise HTTPException(404, "Остановка не найдена")


@app.get(BASE + "/shifts/{sid}")
def detail(sid: int, conn: DB, user: User):
    g = shift_group(conn, user, sid)
    events, minutes = [], {}
    for s in g["states"]:
        if s["state"] != "STOP":
            continue
        key = (sid, s["record_id"])
        history = conn.execute(
            "SELECT revision,category,comment,author,created_at FROM decisions WHERE shift_id=%s AND event=%s ORDER BY revision DESC",
            key,
        ).fetchall()
        analysis = conn.execute(
            "SELECT status,result FROM assessments WHERE shift_id=%s AND event=%s ORDER BY id DESC LIMIT 1",
            key,
        ).fetchone()
        category = history[0]["category"] if history else "pending"
        minutes[category] = minutes.get(category, 0) + duration(s) / 60
        events.append(
            dict(
                **s,
                seconds=duration(s),
                evidence=evidence(g, s),
                history=history,
                analysis=analysis,
            )
        )
    return {
        "shift": {
            **g["shifts"][0],
            "ideal_cycle_s": float(g["shifts"][0]["ideal_cycle_s"]),
        },
        "metrics": facts(g),
        "states": g["states"],
        "cycles": g["cycles"],
        "episodes": slowdown_episodes(g),
        "events": events,
        "minutes": minutes,
    }


@app.get(BASE + "/shifts/{sid}/episodes/{episode_id}")
def episode_detail(
    sid: int,
    episode_id: int,
    conn: DB,
    user: User,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
):
    group = shift_group(conn, user, sid)
    episodes = slowdown_episodes(group)
    if not 1 <= episode_id <= len(episodes):
        raise HTTPException(404, "Эпизод не найден")
    selected = episodes[episode_id - 1]
    first = selected["offset"]
    count = selected["cycle_count"]
    return {
        "episode": selected,
        "cycles": group["cycles"][first + offset : first + min(count, offset + limit)],
        "evidence": evidence(group, selected),
        "next_offset": offset + limit if offset + limit < count else None,
    }


@app.post(BASE + "/shifts/{sid}/events/{event}/analysis", status_code=202)
def analyze(sid: int, event: str, conn: DB, user: User):
    require_master(user)
    stop_for(shift_group(conn, user, sid, lock=True), event)
    active = conn.execute(
        "SELECT id FROM assessments WHERE shift_id=%s AND event=%s AND status='queued'",
        (sid, event),
    ).fetchone()
    return (
        active
        or conn.execute(
            "INSERT INTO assessments(shift_id,event) VALUES(%s,%s) RETURNING id",
            (sid, event),
        ).fetchone()
    )


class Decision(BaseModel):
    expected_version: int = Field(ge=0)
    category: Literal["failure", "changeover", "material_wait", "other"]
    comment: str = Field(default="", max_length=1500)


@app.put(BASE + "/shifts/{sid}/events/{event}/decision")
def decide(
    sid: int,
    event: str,
    body: Decision,
    request_id: Annotated[uuid.UUID, Header(alias="Idempotency-Key")],
    conn: DB,
    user: User,
):
    require_master(user)
    stop_for(shift_group(conn, user, sid, lock=True), event)
    existing = conn.execute(
        "SELECT * FROM decisions WHERE author=%s AND request_id=%s",
        (user["username"], request_id),
    ).fetchone()
    if existing:
        if (
            existing["shift_id"] != sid
            or existing["event"] != event
            or any(existing[k] != v for k, v in body.model_dump().items())
        ):
            raise HTTPException(409, "Ключ запроса уже использован")
        return {"revision": existing["revision"]}
    revision = conn.execute(
        "SELECT coalesce(max(revision),0) AS v FROM decisions WHERE shift_id=%s AND event=%s",
        (sid, event),
    ).fetchone()["v"]
    if revision != body.expected_version:
        raise HTTPException(409, "Решение уже изменилось. Обновите смену.")
    conn.execute(
        """INSERT INTO decisions(shift_id,event,revision,category,comment,author,request_id,expected_version)
                 VALUES(%s,%s,%s,%s,%s,%s,%s,%s)""",
        (
            sid,
            event,
            revision + 1,
            body.category,
            body.comment,
            user["username"],
            request_id,
            revision,
        ),
    )
    return {"revision": revision + 1}


# Local production-build preview. Compose serves the same bundle with nginx.

if (ROOT / "frontend/dist/index.html").is_file():
    app.mount("/", StaticFiles(directory=ROOT / "frontend/dist", html=True), name="web")
