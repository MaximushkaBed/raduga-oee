import { SourceRecords } from "./SourceRecords";
import { Icon } from "./Icons";
import { Workspace, Section, titles } from "./Workspace";
import {
  ShiftsView,
  Events,
  Forecast,
  Scenario,
  Settings,
  Help,
} from "./ProductionViews";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, Detail, fmt, labels, ShiftRef, Stop, time, User } from "./types";
import { Overview } from "./Overview";
import "./style.css";

type Batch = { id: string; shifts: string[]; cycles: number };
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const route = () => location.hash.slice(1) || "overview";
function EventForm({
  event: e,
  detail,
  sid,
  refresh,
}: {
  event: Stop;
  detail: Detail;
  sid: number;
  refresh: () => Promise<void>;
}) {
  const result = e.analysis?.result;
  const [category, setCategory] = useState(
    e.history[0]?.category || result?.category || "",
  );
  const [comment, setComment] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const path = "/shifts/" + sid + "/events/" + encodeURIComponent(e.record_id);
  useEffect(() => {
    if (!category && result?.category) setCategory(result.category);
  }, [result?.category]);
  useEffect(() => {
    if (e.analysis?.status !== "queued") return;
    const timer = setInterval(
      () => refresh().catch((err) => setError(err.message)),
      1000,
    );
    return () => clearInterval(timer);
  }, [e.analysis?.status, sid, e.record_id]);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <a href={"#shift/" + sid}>← К обзору смены</a>
      <div className="heading event-heading">
        <div>
          <h1>События смены {detail.shift.shift_id}</h1>
          <p>{detail.shift.machine_id} · Учебный набор</p>
        </div>
        <div className="event-stats">
          <div>
            <small>Простой</small>
            <strong>{fmt(detail.metrics.stop / 60)} мин</strong>
          </div>
          <div>
            <small>OEE</small>
            <strong>
              {detail.metrics.oee === null
                ? "—"
                : fmt(100 * detail.metrics.oee) + "%"}
            </strong>
          </div>
        </div>
      </div>
      <div className="event-layout">
        <div className="queue">
          <h3>
            Остановки смены{" "}
            <small className="count">{detail.events.length}</small>
          </h3>
          {detail.events.map((st) => (
            <a
              key={st.record_id}
              className={st.record_id === e.record_id ? "current" : ""}
              href={"#shift/" + sid + "/" + st.record_id}
            >
              <b>
                {time(st.start)}–{time(st.end)}
              </b>{" "}
              · {fmt(st.seconds / 60)} мин
              <small>{labels[st.history[0]?.category || "pending"]}</small>
            </a>
          ))}
        </div>
        <div className="stop-detail">
          <div className="heading">
            <h2>
              Остановка {time(e.start)}–{time(e.end)}
            </h2>
            <span className={"status " + (!e.history.length ? "warn" : "")}>
              {labels[e.history[0]?.category || "pending"]}
            </span>
          </div>
          <div className="timeline" aria-label="Интервал остановки в смене">
            {detail.states.map((st) => (
              <div
                className={st.state}
                key={st.record_id}
                style={{
                  flex: Date.parse(st.end) - Date.parse(st.start),
                  opacity: st.record_id === e.record_id ? 1 : 0.47,
                }}
              />
            ))}
          </div>
          <small>
            {fmt(e.seconds / 60)} мин · {e.record_id}
          </small>
          <section>
            <h3>Доказательства</h3>
            {e.evidence.map((r) => (
              <article key={r.record_id}>
                <small>
                  {r.message ? "Станок" : "Мастер"} · {time(r.time || r.start!)}{" "}
                  · {r.record_id}
                </small>
                <p>{r.message || r.comment}</p>
                <details>
                  <summary>Открыть в источнике</summary>
                  <dl>
                    {Object.entries(r).map(([k, v]) => (
                      <div className="line" key={k}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              </article>
            ))}
            {!e.evidence.length && <p>Нет связанных записей</p>}
          </section>
          <section className="ai-box">
            <h3>
              <Icon name="spark" size={16} /> Предложение ИИ
            </h3>
            {result && (
              <>
                <h3>
                  {result.category
                    ? labels[result.category]
                    : result.conflict
                      ? "Нужно уточнить"
                      : "Недостаточно свидетельств"}
                </h3>
                <p>{result.explanation}</p>
                <small>{result.model}</small>
              </>
            )}
            {e.analysis?.status === "failed" && (
              <p role="alert">Не удалось выполнить анализ</p>
            )}
            <p>
              <button
                disabled={busy || e.analysis?.status === "queued"}
                onClick={() =>
                  run(async () => {
                    await api(path + "/analysis", { method: "POST" });
                  })
                }
              >
                {e.analysis?.status === "queued"
                  ? "Идёт анализ…"
                  : result
                    ? "Повторить анализ"
                    : "Проанализировать записи"}
              </button>
            </p>
          </section>
          <section>
            <h2>Решение мастера</h2>
            <div className="radio-row" role="radiogroup" aria-label="Категория">
              {Object.entries(labels)
                .filter(([k]) => k !== "pending")
                .map(([k, v]) => (
                  <label key={k}>
                    <input
                      type="radio"
                      name="decision-category"
                      value={k}
                      checked={category === k}
                      onChange={() => setCategory(k)}
                    />
                    {v}
                  </label>
                ))}
            </div>
            <label>
              Комментарий
              <textarea
                maxLength={1500}
                value={comment}
                onChange={(ev) => setComment(ev.target.value)}
              />
            </label>
            <button
              className="primary"
              disabled={busy || !category}
              onClick={() =>
                run(async () => {
                  const init = json("PUT", {
                    category,
                    comment,
                    expected_version: e.history[0]?.revision || 0,
                  });
                  await api(path + "/decision", {
                    ...init,
                    headers: {
                      ...init.headers,
                      "Idempotency-Key": crypto.randomUUID(),
                    },
                  });
                  setComment("");
                })
              }
            >
              Сохранить решение
            </button>
            {error && <p role="alert">{error}</p>}
            {!!e.history.length && (
              <details className="decision-log">
                <summary>История решений · {e.history.length}</summary>
                {e.history.map((h) => (
                  <article key={h.revision}>
                    <b>{labels[h.category]}</b> · {h.author} ·{" "}
                    {new Date(h.created_at).toLocaleString("ru-RU")}
                    <p>{h.comment}</p>
                  </article>
                ))}
              </details>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
function App() {
  const [user, setUser] = useState<User | null>(null),
    [ready, setReady] = useState(false),
    [view, setView] = useState(route);
  const [list, setList] = useState<ShiftRef[]>([]),
    [listReady, setListReady] = useState(false),
    [loaded, setLoaded] = useState<{ sid: number; detail: Detail } | null>(
      null,
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [batch, setBatch] = useState<Batch | null>(null);
  const [, id, eventId] = view.split("/"),
    sid = Number(id);
  const detail = loaded?.sid === sid ? loaded.detail : null;
  async function loadList() {
    setList(await api<ShiftRef[]>("/shifts"));
    setListReady(true);
  }
  async function reload() {
    const data = await api<Detail>("/shifts/" + sid);
    if (route().split("/")[1] === String(sid)) setLoaded({ sid, detail: data });
    await loadList();
  }
  useEffect(() => {
    api<User>("/me")
      .then(setUser)
      .catch(() => {})
      .finally(() => setReady(true));
    const change = () => {
      setView(route());
      setError("");
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    if (user) loadList().catch((e) => setError(e.message));
  }, [user]);
  useEffect(() => {
    let active = true;
    setLoaded(null);
    if (user && sid && view.startsWith("shift/"))
      api<Detail>("/shifts/" + sid)
        .then((d) => {
          if (active) setLoaded({ sid, detail: d });
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    return () => {
      active = false;
    };
  }, [user, sid, view.split("/")[0]]);
  useEffect(() => {
    if (user && list.length && view === "overview")
      location.replace("#shift/" + list[0].id);
  }, [list, view, user]);
  async function run(fn: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!ready) return <main>Загрузка…</main>;
  if (!user)
    return (
      <main className="login">
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            const f = new FormData(ev.currentTarget);
            run(async () => {
              await api("/login", json("POST", Object.fromEntries(f)));
              setUser(await api<User>("/me"));
            });
          }}
        >
          <div className="brand">Радуга</div>
          <h1>Вход в производство</h1>
          <label>
            Имя пользователя
            <input name="username" autoComplete="username" required />
          </label>
          <label>
            Пароль
            <input
              name="password"
              autoComplete="current-password"
              type="password"
              required
            />
          </label>
          <button className="primary" disabled={busy}>
            Войти
          </button>
          {error && <p role="alert">{error}</p>}
        </form>
      </main>
    );
  const current = detail?.events.find((e) => e.record_id === eventId);
  const root = view.split("/")[0];
  const section: Section = eventId
    ? "events"
    : root in titles
      ? (root as Section)
      : "overview";
  return (
    <Workspace
      section={section}
      view={view}
      user={user}
      rows={list}
      logout={() =>
        run(async () => {
          await api("/logout", { method: "POST" });
          setUser(null);
          setList([]);
          setListReady(false);
          setLoaded(null);
          setBatch(null);
        })
      }
    >
      {error && <p role="alert">{error}</p>}
      {!listReady || (view === "overview" && list.length > 0) ? (
        !error && <p role="status">Загрузка производства…</p>
      ) : root === "machines" || root === "shifts" ? (
        <ShiftsView
          key={root + String(!!list.length)}
          rows={list}
          machines={root === "machines"}
        />
      ) : root === "events" ? (
        <Events rows={sid ? list.filter((s) => s.id === sid) : list} />
      ) : root === "forecast" ? (
        <Forecast rows={list} />
      ) : root === "scenarios" ? (
        <Scenario key={sid} rows={list} initial={sid} />
      ) : root === "settings" ? (
        <Settings user={user} />
      ) : root === "help" ? (
        <Help />
      ) : view === "sources" ? (
        <>
          <h1>Источники</h1>
          <p>Данные для анализа производства</p>
          {list
            .filter((s) => s.metrics.unknown > 0)
            .map((s) => (
              <div className="source-notice" key={s.id}>
                <div>
                  <b>
                    {s.code} · {fmt(s.metrics.unknown / 60)} минут без связи
                  </b>
                  <p>
                    Покрытие планового времени{" "}
                    {fmt(100 * (s.metrics.coverage || 0))}%
                  </p>
                </div>
                <a href={"#shift/" + s.id}>Открыть смену ↗</a>
              </div>
            ))}
          <div className="summary-strip">
            <div>
              <small>Учебный набор</small>
              <strong>{list.length} смен</strong>
            </div>
            <div>
              <small>Оборудование</small>
              <strong>{new Set(list.map((s) => s.machine)).size} станка</strong>
            </div>
            <div>
              <small>Циклы</small>
              <strong>
                {fmt(list.reduce((n, s) => n + s.cycle_count, 0))}
              </strong>
            </div>
          </div>
          <section>
            <h2>Импорт смен</h2>
            <p>
              Выберите семь CSV одного набора или откройте пример участника.
            </p>
            <div className="actions">
              <label className="file">
                Выбрать CSV
                <input
                  type="file"
                  multiple
                  accept=".csv"
                  disabled={busy}
                  onChange={(ev) => {
                    const data = new FormData();
                    Array.from(ev.target.files || []).forEach((f) =>
                      data.append("files", f),
                    );
                    ev.target.value = "";
                    setBatch(null);
                    run(async () =>
                      setBatch(
                        await api("/imports/preview", {
                          method: "POST",
                          body: data,
                        }),
                      ),
                    );
                  }}
                />
              </label>
              {[
                ["basic", "Пример S01"],
                ["advanced", "Пример S02–S10"],
              ].map(([k, n]) => (
                <button
                  key={k}
                  disabled={busy}
                  onClick={() => {
                    setBatch(null);
                    run(async () =>
                      setBatch(
                        await api("/imports/sample/" + k, {
                          method: "POST",
                        }),
                      ),
                    );
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
            {batch && (
              <article>
                <h3>Предпросмотр</h3>
                <p>
                  Смены {batch.shifts.join(", ")} · циклов {fmt(batch.cycles)}
                </p>
                <button
                  disabled={busy}
                  className="primary"
                  onClick={() =>
                    run(async () => {
                      const res = await api<{ ids: number[] }>(
                        "/imports/" + batch.id + "/commit",
                        { method: "POST" },
                      );
                      setBatch(null);
                      await loadList();
                      if (route() === "sources")
                        location.hash = "shift/" + res.ids[0];
                    })
                  }
                >
                  Подтвердить импорт
                </button>
              </article>
            )}
          </section>
          <SourceRecords rows={list} />
        </>
      ) : sid && detail ? (
        eventId ? (
          current ? (
            <EventForm
              detail={detail}
              key={sid + eventId}
              event={current}
              sid={sid}
              refresh={reload}
            />
          ) : (
            <p>Остановка не найдена</p>
          )
        ) : (
          <Overview
            key={sid}
            sid={sid}
            shifts={list}
            d={detail}
            open={(k) => {
              location.hash = "shift/" + sid + "/" + k;
            }}
          />
        )
      ) : sid ? (
        !error && <p role="status">Загрузка смены…</p>
      ) : (
        <>
          <h1>{view === "shifts" ? "Смены" : "Обзор производства"}</h1>
          <section>
            {list.length ? (
              list.map((s) => (
                <a className="eventrow" href={"#shift/" + s.id} key={s.id}>
                  <b>{s.code}</b>
                  <span>{s.machine}</span>
                  <span>Открыть →</span>
                </a>
              ))
            ) : (
              <>
                <h2>Загрузите первую смену</h2>
                <p>
                  После импорта здесь появятся выпуск, OEE и остановки станка.
                </p>
                <a href="#sources">Открыть источники →</a>
              </>
            )}
          </section>
        </>
      )}
    </Workspace>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
