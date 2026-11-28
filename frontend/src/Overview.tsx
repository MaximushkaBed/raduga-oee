import { Detail, fmt, pct, time, labels } from "./types";
const names: Record<string, string> = {
  RUN: "Работа",
  STOP: "Остановка",
  BREAK: "Перерыв",
  NO_SIGNAL: "Нет связи",
};
export function Overview({
  d,
  open,
}: {
  d: Detail;
  open: (id: string) => void;
}) {
  const { shift: s, metrics: m } = d;
  const start = Date.parse(s.start),
    span = Date.parse(s.end) - start;
  const x = (ms: number) => (1000 * (ms - start)) / span;
  const peak = d.cycles.reduce(
    (v, c) => Math.max(v, c.duration_s),
    s.ideal_cycle_s,
  );
  const top = peak * 1.2;
  const y = (v: number) => 140 - (110 * v) / top;
  return (
    <>
      <div className="heading">
        <div>
          <h1>Обзор смены {s.shift_id}</h1>
          <p>
            {s.machine_id} · {s.product} · {time(s.start)}–{time(s.end)}
          </p>
        </div>
        <span className="pill">
          {m.complete ? "Полные данные" : "Частичные данные"}
        </span>
      </div>
      <section className="kpis">
        {[
          [
            "Выполнение задания",
            pct(m.fulfillment),
            "План " + fmt(s.target_good) + " шт",
          ],
          [
            m.complete ? "Годные изделия" : "Наблюдаемые годные",
            fmt(m.good),
            "Выпуск " + fmt(m.produced) + " шт",
          ],
          ["OEE", pct(m.oee), "Эффективность оборудования"],
          ["Брак", fmt(m.rejected) + " шт", "По сводке ОТК"],
        ].map(([a, b, c]) => (
          <div key={a}>
            <small>{a}</small>
            <strong>{b}</strong>
            <small>{c}</small>
          </div>
        ))}
      </section>
      <div className="grid">
        <section>
          <h2>Длительность цикла</h2>
          <p>
            Норматив {fmt(s.ideal_cycle_s)} с
            {d.cycles.length > 0 &&
              " · самый длинный цикл " +
                fmt(d.cycles.reduce((v, c) => Math.max(v, c.duration_s), 0)) +
                " с"}
          </p>
          <svg
            className="chart"
            viewBox="0 0 1000 160"
            preserveAspectRatio="none"
            role="img"
            aria-label="График длительности циклов во времени"
          >
            {[0, s.ideal_cycle_s, top].map((v, i) => (
              <line
                key={i}
                x1="0"
                x2="1000"
                y1={y(v)}
                y2={y(v)}
                stroke="#d9dbd6"
                strokeDasharray="5 4"
              />
            ))}
            {d.states
              .filter((r) => r.state === "RUN")
              .map((r) => {
                const points = d.cycles
                  .filter(
                    (c) =>
                      Date.parse(c.end) > Date.parse(r.start) &&
                      Date.parse(c.end) <= Date.parse(r.end),
                  )
                  .map((c) => x(Date.parse(c.end)) + "," + y(c.duration_s))
                  .join(" ");
                return (
                  <polyline
                    key={r.record_id}
                    fill="none"
                    stroke="#5263e0"
                    strokeWidth="2.5"
                    points={points}
                  />
                );
              })}
          </svg>
          <div className="axis">
            <span>{time(s.start)}</span>
            <span>{time(s.end)}</span>
          </div>
          <div className="timeline">
            {d.states.map((r) => (
              <div
                key={r.record_id}
                className={r.state}
                style={{ flex: Date.parse(r.end) - Date.parse(r.start) }}
                title={names[r.state] + " " + time(r.start) + "–" + time(r.end)}
              />
            ))}
          </div>
          <div className="legend">
            {[...new Set(d.states.map((r) => r.state))].map((k) => (
              <span key={k}>
                <i className={k} />
                {names[k]}
              </span>
            ))}
          </div>
        </section>
        <section>
          <h2>{m.complete ? "Потери выпуска" : "Покрытие данными"}</h2>
          {m.complete ? (
            <>
              <p>От теоретического максимума {fmt(m.maximum)} шт</p>
              {[
                ["Остановки", m.stop_loss],
                ["Изменение темпа", m.speed_loss],
                ["Брак", m.rejected],
              ].map(([k, v]) => (
                <div className="line" key={String(k)}>
                  <span>{k}</span>
                  <b>{fmt(Number(v))} шт</b>
                </div>
              ))}
              <div className="callout">
                До сменного задания · {fmt(m.shortage)} шт
              </div>
            </>
          ) : (
            <>
              <strong>{pct(m.coverage)}</strong>
              <p>
                {fmt(m.unknown / 60)} мин без связи. Итоги за полную смену
                неизвестны.
              </p>
            </>
          )}
        </section>
      </div>
      <section>
        <h2>Остановки</h2>
        {d.events.map((e) => (
          <button
            className="eventrow"
            key={e.record_id}
            onClick={() => open(e.record_id)}
          >
            <b>
              {time(e.start)}–{time(e.end)}
            </b>
            <span>{fmt(e.seconds / 60)} мин</span>
            <span>{labels[e.history[0]?.category || "pending"]}</span>
            <span>Разобрать →</span>
          </button>
        ))}
        <p>
          {Object.entries(d.minutes)
            .map(([k, v]) => labels[k] + " · " + fmt(v) + " мин")
            .join("　/　")}
        </p>
      </section>
      <section>
        <details>
          <summary>Как рассчитан OEE · {pct(m.oee)}</summary>
          <p>
            Доступность {pct(m.availability)} · работа {fmt(m.run / 60)} из{" "}
            {fmt(s.planned_seconds / 60)} плановых минут.
          </p>
          <p>
            Производительность {pct(m.performance)} · {fmt(m.produced)} шт ×{" "}
            {fmt(m.ideal_seconds_per_piece)} с/шт за {fmt(m.run)} с работы.
          </p>
          <p>
            Качество {pct(m.quality)} · {fmt(m.good)} годных из{" "}
            {fmt(m.produced)} зарегистрированных изделий.
          </p>
        </details>
      </section>
      {m.counterfactual && (
        <section>
          <details>
            <summary>Расчёт при нормативной длительности цикла</summary>
            <p>
              В каждом рабочем интервале учитываются целые циклы по{" "}
              {fmt(s.ideal_cycle_s)} с. Сохраняем фактические интервалы работы и
              долю годных {pct(m.quality)}.
            </p>
            <div className="line">
              <span>Расчётный выпуск</span>
              <b>{fmt(m.counterfactual.produced)} шт</b>
            </div>
            <div className="line">
              <span>Ожидаемые годные / брак</span>
              <b>
                {fmt(m.counterfactual.expected_good)} /{" "}
                {fmt(m.counterfactual.expected_rejected)} шт
              </b>
            </div>
            <div className="line">
              <span>Изменение годного выпуска</span>
              <b>{fmt(m.counterfactual.gain)} шт</b>
            </div>
            <div className="line">
              <span>Расчётный OEE</span>
              <b>{pct(m.counterfactual.oee)}</b>
            </div>
          </details>
        </section>
      )}
    </>
  );
}
