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
  sid,
  refresh,
}: {
  event: Stop;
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
      <h1>
        Остановка {time(e.start)}–{time(e.end)}
      </h1>
      <p>
        {fmt(e.seconds / 60)} мин · {e.record_id}
      </p>
      <section>
        <h2>Исходные записи</h2>
        {e.evidence.map((r) => (
          <article key={r.record_id}>
            <small>
              {r.message ? "Станок" : "Мастер"} · {time(r.time || r.start!)} ·{" "}
              {r.record_id}
            </small>
            <p>{r.message || r.comment}</p>
          </article>
        ))}
        {!e.evidence.length && <p>Нет связанных записей</p>}
      </section>
      <section>
        <h2>Предложение ИИ</h2>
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
        <label>
          Категория
          <select
            value={category}
            onChange={(ev) => setCategory(ev.target.value)}
          >
            <option value="">Выберите категорию</option>
            {Object.entries(labels)
              .filter(([k]) => k !== "pending")
              .map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
          </select>
        </label>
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
        {e.history.map((h) => (
          <article key={h.revision}>
            <b>{labels[h.category]}</b> · {h.author} ·{" "}
            {new Date(h.created_at).toLocaleString("ru-RU")}
            <p>{h.comment}</p>
          </article>
        ))}
      </section>
    </>
  );
}
function App() {
  const [user, setUser] = useState<User | null>(null),
    [ready, setReady] = useState(false),
    [view, setView] = useState(route);
  const [list, setList] = useState<ShiftRef[]>([]),
    [detail, setDetail] = useState<Detail | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [batch, setBatch] = useState<Batch | null>(null);
  const [, id, eventId] = view.split("/"),
    sid = Number(id);
  async function loadList() {
    setList(await api<ShiftRef[]>("/shifts"));
  }
  async function reload() {
    setDetail(await api<Detail>("/shifts/" + sid));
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
    setDetail(null);
    if (user && sid)
      api<Detail>("/shifts/" + sid)
        .then((d) => {
          if (active) setDetail(d);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    return () => {
      active = false;
    };
  }, [user, sid]);
  useEffect(() => {
    if (user && list.length && view === "overview")
      location.hash = "shift/" + list[0].id;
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
          <div className="brand">✣ Радуга</div>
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
  return (
    <div className="shell">
      <aside>
        <div className="brand">✣ Радуга</div>
        <nav>
          {[
            ["overview", "Обзор"],
            ["shifts", "Смены"],
            ["sources", "Источники"],
          ].map(([k, n]) => (
            <a
              className={
                view === k || (k === "overview" && sid) ? "active" : ""
              }
              key={k}
              href={"#" + k}
            >
              {n}
            </a>
          ))}
        </nav>
        <div className="profile">
          <b>{user.display_name}</b>
          <small>Мастер участка</small>
          <button
            onClick={() =>
              run(async () => {
                await api("/logout", { method: "POST" });
                setUser(null);
                setBatch(null);
                setList([]);
                setDetail(null);
              })
            }
          >
            Выйти
          </button>
        </div>
      </aside>
      <div>
        <header>
          Радуга KDR <span>/</span> Пластмассы
        </header>
        <main>
          {error && <p role="alert">{error}</p>}
          {view === "sources" ? (
            <>
              <h1>Источники данных</h1>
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
                      Смены {batch.shifts.join(", ")} · циклов{" "}
                      {fmt(batch.cycles)}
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
                          if (route() === "sources") location.hash = "shift/" + res.ids[0];
                        })
                      }
                    >
                      Подтвердить импорт
                    </button>
                  </article>
                )}
              </section>
            </>
          ) : sid && detail ? (
            eventId ? (
              current ? (
                <EventForm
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
                d={detail}
                open={(k) => {
                  location.hash = "shift/" + sid + "/" + k;
                }}
              />
            )
          ) : sid ? (
            <p>Загрузка смены…</p>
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
                      После импорта здесь появятся выпуск, OEE и остановки
                      станка.
                    </p>
                    <a href="#sources">Открыть источники →</a>
                  </>
                )}
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
