import { useEffect, useRef, useState } from "react";
import { api, Detail, Episode, EpisodePage, fmt, time } from "./types";

const names: Record<string, string> = {
  RUN: "Работа",
  STOP: "Остановка",
  BREAK: "Перерыв",
  NO_SIGNAL: "Нет связи",
};
const sec = (v: string) =>
  new Date(v).toLocaleTimeString("ru-RU", { timeZone: "Asia/Almaty" });
export function EpisodeDialog({
  sid,
  episodes,
  selected,
  onChange,
  close,
}: {
  sid: number;
  episodes: Episode[];
  selected: Episode;
  onChange: (id: number) => void;
  close: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [offset, setOffset] = useState(0),
    [page, setPage] = useState<EpisodePage | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    modal.current?.showModal();
  }, []);
  useEffect(() => {
    let current = true;
    setPage(null);
    setError("");
    api<EpisodePage>(
      `/shifts/${sid}/episodes/${selected.id}?offset=${offset}&limit=6`,
    )
      .then((p) => current && setPage(p))
      .catch((e) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [sid, selected.id, offset]);
  function move(id: number) {
    setOffset(0);
    onChange(id);
  }
  return (
    <dialog
      ref={modal}
      className="episode-dialog"
      aria-labelledby="episode-title"
      onCancel={close}
      onClick={(e) => {
        if (e.target === modal.current) close();
      }}
    >
      <div>
        <div className="dialog-head">
          <small>События смены / Циклы</small>
          <button aria-label="Закрыть разбор" onClick={close}>
            ×
          </button>
        </div>
        <div className="heading">
          <h2 id="episode-title">Замедление цикла</h2>
          <div className="pager">
            <button
              disabled={selected.id === 1}
              onClick={() => move(selected.id - 1)}
            >
              ←
            </button>
            {selected.id} из {episodes.length}
            <button
              disabled={selected.id === episodes.length}
              onClick={() => move(selected.id + 1)}
            >
              →
            </button>
          </div>
        </div>
        <p>
          {sec(selected.start)}–{sec(selected.end)}
        </p>
        <div className="episode-kpis">
          {[
            [fmt(selected.mean_cycle_s) + " с", "Средний цикл"],
            [fmt(selected.ideal_cycle_s) + " с", "Норматив"],
            [fmt(selected.cycle_count), "Циклов"],
            [fmt(selected.produced) + " шт", "Произведено"],
            [fmt(selected.lost_seconds / 60) + " мин", "Потеря времени"],
            [fmt(selected.equivalent_pieces) + " шт", "Эквивалент потери"],
          ].map(([v, k]) => (
            <div key={k}>
              <strong>{v}</strong>
              <small>{k}</small>
            </div>
          ))}
        </div>
        <h3>Исходные циклы</h3>
        {error ? (
          <p role="alert">{error}</p>
        ) : page ? (
          <>
            <table>
              <thead>
                <tr>
                  <th>№</th>
                  <th>Завершение</th>
                  <th>Цикл</th>
                  <th>Выпуск</th>
                </tr>
              </thead>
              <tbody>
                {page.cycles.map((c) => (
                  <tr key={c.cycle_no}>
                    <td>{c.cycle_no}</td>
                    <td>{sec(c.end)}</td>
                    <td>{fmt(c.duration_s)} с</td>
                    <td>{c.produced} шт</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="pager">
              <button disabled={!offset} onClick={() => setOffset(offset - 6)}>
                Назад
              </button>
              {offset + 1}–{offset + page.cycles.length} из{" "}
              {selected.cycle_count}
              <button
                disabled={page.next_offset === null}
                onClick={() => setOffset(page.next_offset!)}
              >
                Далее
              </button>
            </div>
            <p>
              {page.evidence.length
                ? page.evidence.map((r) => r.message || r.comment).join(" · ")
                : "Причина не установлена. За этот интервал нет сообщений станка и заметок мастера."}
            </p>
          </>
        ) : (
          <p>Загрузка циклов…</p>
        )}
      </div>
    </dialog>
  );
}

export function ShiftChart({
  d,
  onEpisode,
  openStop,
}: {
  d: Detail;
  onEpisode: (id: number) => void;
  openStop: (id: string) => void;
}) {
  const [tab, setTab] = useState(d.metrics.complete ? "Циклы" : "Ход смены"),
    [width, setWidth] = useState(600);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.max(180, entry.contentRect.width)),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const { shift: s, cycles, states } = d;
  const episodes = d.episodes || [];
  const start = Date.parse(s.start),
    end = Date.parse(s.end),
    span = end - start;
  const left = 42,
    right = 12,
    plot = width - left - right,
    height = width < 420 ? 180 : 216,
    base = height - 30;
  const x = (t: number) => left + (plot * (t - start)) / span;
  const gross = tab === "Выпуск";
  const [min, max] = cycles.reduce(
    ([lo, hi], c) => [Math.min(lo, c.duration_s), Math.max(hi, c.duration_s)],
    [s.ideal_cycle_s, s.ideal_cycle_s],
  );
  const range = Math.max(5, max - min),
    low = gross ? 0 : Math.max(0, min - range * 0.45),
    high = gross ? Math.max(1, d.metrics.produced) * 1.06 : max + range * 0.5;
  const y = (n: number) => base - ((n - low) / (high - low)) * (base - 15);
  const ticks = gross
    ? [0, Math.floor(d.metrics.produced / 2), d.metrics.produced]
    : [min, s.ideal_cycle_s, max];
  const marks = width < 420 ? 2 : 4;
  let accumulated = 0;
  const lines: string[] = [];
  let previous = NaN;
  for (const c of cycles) {
    const finish = Date.parse(c.end),
      begin = finish - c.duration_s * 1000,
      y0 = y(gross ? accumulated : c.duration_s);
    if (previous !== begin) lines.push(`M${x(begin)} ${y0}`);
    else lines[lines.length - 1] += `V${y0}`;
    accumulated += c.produced;
    lines[lines.length - 1] +=
      `H${x(finish)}` + (gross ? `V${y(accumulated)}` : "");
    previous = finish;
  }
  return (
    <div ref={box} className="chart-module">
      <h2>
        {tab === "Циклы"
          ? "Длительность цикла"
          : tab === "Выпуск"
            ? "Накопленный выпуск"
            : "Ход смены"}
      </h2>
      <div className="chart-tabs" aria-label="Вид графика">
        {["Циклы", "Ход смены", "Выпуск"].map((k) => (
          <button aria-pressed={tab === k} key={k} onClick={() => setTab(k)}>
            {k}
          </button>
        ))}
      </div>
      {tab !== "Ход смены" && (
        <>
          <svg
            className="plot"
            viewBox={`0 0 ${width} ${height}`}
            role="group"
            aria-label={
              gross
                ? "Выпуск по наблюдаемым циклам"
                : "Длительность циклов и участки замедления"
            }
          >
            {!gross &&
              episodes.map((ep) => (
                <rect
                  className="episode-band"
                  x={x(Date.parse(ep.start))}
                  width={Math.max(
                    1,
                    x(Date.parse(ep.end)) - x(Date.parse(ep.start)),
                  )}
                  y="8"
                  height={base - 8}
                  key={ep.id}
                  role="button"
                  tabIndex={0}
                  aria-label={"Разобрать замедление " + ep.id}
                  onClick={() => onEpisode(ep.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onEpisode(ep.id);
                    }
                  }}
                >
                  <title>
                    {sec(ep.start)}–{sec(ep.end)} · {fmt(ep.mean_cycle_s)} с
                  </title>
                </rect>
              ))}
            {[...new Set(ticks)].map((v) => (
              <g key={v} pointerEvents="none">
                <line
                  x1={left}
                  x2={width - right}
                  y1={y(v)}
                  y2={y(v)}
                  stroke="#d0d2cf"
                  strokeDasharray="4 4"
                />
                <text x={left - 6} y={y(v) + 4} textAnchor="end">
                  {fmt(v)}
                  {gross ? "" : " с"}
                </text>
              </g>
            ))}
            <path
              d={lines.join(" ")}
              fill="none"
              stroke="#535fe2"
              strokeWidth="2"
              strokeLinejoin="round"
              pointerEvents="none"
            />
            <line
              x1={left}
              x2={width - right}
              y1={base}
              y2={base}
              stroke="#bfc3bb"
            />
            {Array.from({ length: marks + 1 }, (_, i) => (
              <text
                key={i}
                x={left + (plot * i) / marks}
                y={base + 19}
                textAnchor={i === marks ? "end" : i === 0 ? "start" : "middle"}
              >
                {time(new Date(start + (span * i) / marks).toISOString())}
              </text>
            ))}
          </svg>
          <div className="chart-caption">
            {gross
              ? "Изделия до контроля качества · по завершениям циклов"
              : `Норматив ${fmt(s.ideal_cycle_s)} с · участков замедления: ${episodes.length}`}
          </div>
        </>
      )}
      <div className={tab === "Ход смены" ? "timeline expanded" : "timeline"}>
        {states.map((st) => {
          const label =
            names[st.state] + " " + time(st.start) + "–" + time(st.end);
          const style = { flex: Date.parse(st.end) - Date.parse(st.start) };
          return st.state === "STOP" ? (
            <button
              key={st.record_id}
              title={label}
              aria-label={label}
              className="STOP"
              style={style}
              onClick={() => openStop(st.record_id)}
            />
          ) : (
            <div
              key={st.record_id}
              title={label}
              className={st.state}
              style={style}
            />
          );
        })}
      </div>
      {tab === "Ход смены" && (
        <div className="time-axis">
          {Array.from({ length: marks + 1 }, (_, i) => (
            <span key={i}>
              {time(new Date(start + (span * i) / marks).toISOString())}
            </span>
          ))}
        </div>
      )}
      <div className="legend">
        {[...new Set(states.map((st) => st.state))].map((k) => (
          <span key={k}>
            <i className={k} />
            {names[k]}
          </span>
        ))}
      </div>
      {tab === "Ход смены" && (
        <details className="state-register">
          <summary>Интервалы смены · {states.length}</summary>{" "}
          <div className="state-log">
            {states.map((st) => (
              <div key={st.record_id}>
                <i className={st.state} />
                <b>{names[st.state]}</b>
                <span>
                  {time(st.start)}–{time(st.end)}
                </span>
                <span>
                  {fmt((Date.parse(st.end) - Date.parse(st.start)) / 60000)} мин
                </span>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
