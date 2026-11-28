import { useState } from "react";
import {
  ShiftRef,
  User,
  dateLabel,
  fmt,
  labels,
  localDate,
  pct,
  time,
} from "./types";

const link = (s: ShiftRef) => "#shift/" + s.id;
const missing = (s: ShiftRef) =>
  s.metrics.complete
    ? "Полные"
    : fmt(s.metrics.unknown / 60) + " мин без связи";
function ShiftTable({ rows }: { rows: ShiftRef[] }) {
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            {[
              "Смена",
              "Дата",
              "Станок",
              "Годные / задание",
              "Выполнение",
              "OEE",
              "Данные",
              "",
            ].map((n, i) => (
              <th key={i}>{n}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <td>
                <b>{s.code}</b>
                <small>
                  {time(s.start)}–{time(s.end)}
                </small>
              </td>
              <td>
                {localDate(s.start).slice(5).split("-").reverse().join(".")}
              </td>
              <td>{s.machine}</td>
              <td>
                {fmt(s.metrics.good)} / {fmt(s.target)}
              </td>
              <td>{pct(s.metrics.fulfillment)}</td>
              <td>{pct(s.metrics.oee)}</td>
              <td>
                <span
                  className={"status " + (!s.metrics.complete ? "warn" : "")}
                >
                  {missing(s)}
                </span>
              </td>
              <td>
                <a href={link(s)}>Открыть смену ↗</a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Comparison({ rows }: { rows: ShiftRef[] }) {
  const [a, A] = useState(rows[0]?.id),
    [b, B] = useState(rows[1]?.id),
    [show, Show] = useState(false);
  const chosen = [
    rows.find((s) => s.id === a),
    rows.find((s) => s.id === b),
  ].filter((r): r is ShiftRef => !!r);
  if (rows.length < 2) return null;
  return (
    <section>
      <h2>Сравнение смен</h2>
      <p>Выберите две смены для сравнения выпуска, OEE и остановок.</p>
      <div className="actions">
        {[a, b].map((v, i) => (
          <select
            key={i}
            aria-label={"Смена для сравнения " + (i + 1)}
            value={v}
            onChange={(e) => {
              (i ? B : A)(+e.target.value);
              Show(false);
            }}
          >
            {rows.map((s) => (
              <option key={s.id} value={s.id}>
                {s.machine} · {s.code}
              </option>
            ))}
          </select>
        ))}
        <button
          className="primary"
          disabled={a === b}
          onClick={() => Show(true)}
        >
          Сравнить смены
        </button>
      </div>
      {show && <ShiftTable rows={chosen} />}
    </section>
  );
}
export function ShiftsView({
  rows,
  machines = false,
}: {
  rows: ShiftRef[];
  machines?: boolean;
}) {
  const days = [...new Set(rows.map((r) => localDate(r.start)))].sort(),
    [day, Day] = useState(machines ? days[0] || "" : ""),
    [machine, Machine] = useState("");
  const shown = rows.filter(
      (s) =>
        (!day || localDate(s.start) === day) &&
        (!machine || s.machine === machine),
    ),
    count = new Set(shown.map((s) => s.machine)).size;
  const lowest = shown
    .filter((s) => s.metrics.complete && s.metrics.shortage)
    .sort(
      (a, b) => (a.metrics.fulfillment ?? 1) - (b.metrics.fulfillment ?? 1),
    )[0];
  return (
    <>
      <div className="heading">
        <div>
          <h1>{machines ? "Обзор производства" : "Смены"}</h1>
          <p>
            {machines
              ? "По станкам · Пластмассы"
              : "Производственные смены и их результаты"}
          </p>
        </div>
        <div className="shift-context">
          <select
            aria-label="Период"
            value={day}
            onChange={(e) => Day(e.target.value)}
          >
            <option value="">Все даты</option>
            {days.map((k) => (
              <option key={k} value={k}>
                {dateLabel(k + "T12:00:00+05:00")}
              </option>
            ))}
          </select>
          <select
            aria-label="Станок"
            value={machine}
            onChange={(e) => Machine(e.target.value)}
          >
            <option value="">Все станки</option>
            {[...new Set(rows.map((r) => r.machine))].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <a href="#sources">
            <i />
            Учебный набор
          </a>
        </div>
      </div>
      <div className="summary-strip">
        {(machines
          ? [
              ["Станки", count],
              [
                "Смены ниже задания",
                shown.filter((s) => s.metrics.shortage).length,
              ],
              [
                "Суммарный простой",
                fmt(shown.reduce((v, s) => v + s.metrics.stop / 60, 0)) +
                  " мин",
              ],
            ]
          : [
              ["Смены", shown.length],
              ["Станки", count],
              [
                "С неполными данными",
                shown.filter((s) => !s.metrics.complete).length,
              ],
            ]
        ).map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      {machines ? (
        <div className="machine-grid">
          <div>
            <h2>Станки</h2>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    {[
                      "Станок",
                      "Изделие",
                      "Смена",
                      "Годные",
                      "Задание",
                      "Выполнение",
                      "OEE",
                      "",
                    ].map((k) => (
                      <th key={k}>{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <b>{s.machine}</b>
                      </td>
                      <td>{s.product}</td>
                      <td>{s.code}</td>
                      <td>
                        {fmt(s.metrics.good)}
                        {!s.metrics.complete && <small>наблюдаемые</small>}
                      </td>
                      <td>{fmt(s.target)}</td>
                      <td>{pct(s.metrics.fulfillment)}</td>
                      <td>{pct(s.metrics.oee)}</td>
                      <td>
                        <a href={link(s)}>Открыть смену ↗</a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="attention">
            <small>Требует внимания</small>
            <h2>
              {lowest ? lowest.machine + " · ниже задания" : "Смены за период"}
            </h2>
            <p>
              {lowest
                ? "Проверьте остановки и замедления."
                : "Откройте смену для разбора."}
            </p>
            {lowest && <a href={link(lowest)}>Открыть {lowest.code} ↗</a>}
          </div>
        </div>
      ) : (
        <ShiftTable rows={shown} />
      )}
      {!shown.length && <p>В выбранном периоде смен нет.</p>}
      {machines && (
        <section>
          <h2>События на проверке</h2>
          <p>
            {shown.reduce(
              (n, s) => n + s.stops.filter((e) => !e.category).length,
              0,
            )}{" "}
            открытых остановок
          </p>
          <a href="#events">Открыть очередь ↗</a>
        </section>
      )}
      <Comparison rows={rows} />
    </>
  );
}
export function Events({ rows }: { rows: ShiftRef[] }) {
  const [filter, F] = useState("Все");
  const all = rows.flatMap((s) => s.stops.map((e) => ({ s, e })));
  const items = all.filter(
    ({ e }) =>
      filter === "Все" ||
      (filter === "На проверке" ? !e.category : !!e.category),
  );
  return (
    <>
      <h1>События производства</h1>
      <p>Остановки станков и решения мастера</p>
      <div className="chart-tabs">
        {["Все", "На проверке", "Подтверждены"].map((k) => (
          <button key={k} aria-pressed={filter === k} onClick={() => F(k)}>
            {k}
          </button>
        ))}
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              {["Смена", "Станок", "Интервал", "Простой", "Решение", ""].map(
                (k) => (
                  <th key={k}>{k}</th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {items.map(({ s, e }) => (
              <tr key={e.record_id + s.id}>
                <td>
                  <b>{s.code}</b>
                </td>
                <td>{s.machine}</td>
                <td>
                  {time(e.start)}–{time(e.end)}
                </td>
                <td>{fmt(e.seconds / 60)} мин</td>
                <td>
                  <span className={"status " + (!e.category ? "warn" : "")}>
                    {labels[e.category || "pending"]}
                  </span>
                </td>
                <td>
                  <a href={link(s) + "/" + e.record_id}>Разобрать ↗</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!items.length && <p>Остановок по фильтру нет.</p>}
    </>
  );
}
export function Scenario({
  rows,
  initial,
}: {
  rows: ShiftRef[];
  initial?: number;
}) {
  const available = rows.filter((s) => s.metrics.counterfactual);
  const [id, Id] = useState(initial || available[0]?.id);
  const s = available.find((r) => r.id === id) || available[0],
    m = s?.metrics,
    c = m?.counterfactual;
  return (
    <>
      <h1>Что, если убрать замедления?</h1>
      <p>Расчётный сценарий · Учебный набор</p>
      {s && m && c ? (
        <>
          <div className="actions">
            <select
              aria-label="Смена сценария"
              value={s.id}
              onChange={(e) => Id(+e.target.value)}
            >
              {available.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.machine} · {r.code}
                </option>
              ))}
            </select>
            <a href={link(s)}>К смене ↗</a>
          </div>
          <div className="machine-grid">
            <div>
              <div className="table-wrap"><table className="data-table compare">
                <thead>
                  <tr>
                    <th>Показатель</th>
                    <th>Смена {s.code}</th>
                    <th>Без замедлений</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ["Годные изделия", fmt(m.good), fmt(c.expected_good)],
                    [
                      "Выполнение задания",
                      pct(m.fulfillment),
                      pct(s.target ? c.expected_good / s.target : null),
                    ],
                    ["OEE", pct(m.oee), pct(c.oee)],
                    [
                      "Остановки",
                      fmt(m.stop / 60) + " мин",
                      fmt(m.stop / 60) + " мин",
                    ],
                    [
                      "Брак",
                      fmt(m.rejected) + " шт",
                      fmt(c.expected_rejected) + " шт",
                    ],
                  ].map(([k, a, b]) => (
                    <tr key={k}>
                      <td>{k}</td>
                      <td>{a}</td>
                      <td>{b}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
              <div className="gain">
                <strong>
                  {c.gain >= 0 ? "+" : ""}
                  {fmt(c.gain)} годных изделий
                </strong>
                <small>При тех же остановках и доле брака</small>
              </div>
            </div>
            <div>
              <h2>Что сохраняем</h2>
              <p>
                Учитываем полные нормативные циклы в каждом непрерывном рабочем
                интервале.
              </p>
              <div className="line">
                Рабочее время <b>{fmt(m.run / 60)} мин</b>
              </div>
              <div className="line">
                Качество <b>{pct(m.quality)}</b>
              </div>
            </div>
          </div>
        </>
      ) : (
        <p>Нужна завершённая смена с полными данными.</p>
      )}
    </>
  );
}
export function Forecast({ rows }: { rows: ShiftRef[] }) {
  const machines = [...new Set(rows.map((r) => r.machine))];
  const [machine, M] = useState(machines[0]);
  const seq = rows
    .filter((r) => r.machine === (machine || machines[0]))
    .sort((a, b) => a.start.localeCompare(b.start));
  const predictions = seq.map((s) => {
    const prior = seq
      .filter(
        (r) =>
          r.product === s.product && r.end <= s.start && r.metrics.complete,
      )
      .slice(-3);
    return {
      s,
      p: prior.length
        ? Math.round(
            prior.reduce((n, r) => n + r.metrics.good, 0) / prior.length,
          )
        : null,
    };
  });
  const pts = predictions.map(({ s, p }) =>
    Math.max(s.metrics.complete ? s.metrics.good : 0, p || 0),
  );
  const max = Math.max(1, ...pts) * 1.08;
  const xp = (i: number) => 50 + (540 * i) / Math.max(1, seq.length - 1),
    yp = (n: number) => 155 - (n / max) * 128;
  const series = (pred: boolean) => {
    let path = "",
      active = false;
    predictions.forEach(({ s, p }, i) => {
      const v = pred ? p : s.metrics.complete ? s.metrics.good : null;
      if (v === null) {
        active = false;
        return;
      }
      path += (active ? " L" : " M") + xp(i) + " " + yp(v);
      active = true;
    });
    return path;
  };
  return (
    <>
      <div className="heading">
        <div>
          <h1>Прогноз</h1>
          <p>Проверка базового прогноза по истории смен</p>
        </div>
        <select
          aria-label="Станок прогноза"
          value={machine || machines[0]}
          onChange={(e) => M(e.target.value)}
        >
          {machines.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </div>
      <div className="machine-grid">
        <div className="darkchart">
          <h2>Прогноз и факт по сменам</h2>
          <small>Годные изделия за смену, шт</small>
          <svg
            viewBox="0 0 620 190"
            role="img"
            aria-label="Историческое сравнение факта и прогноза"
          >
            {[0, 0.5, 1].map((v) => (
              <g key={v}>
                <line
                  x1="50"
                  x2="590"
                  y1={yp(v * max)}
                  y2={yp(v * max)}
                  stroke="#495148"
                />
                <text x="4" y={yp(v * max) + 5}>
                  {fmt(v * max, 0)}
                </text>
              </g>
            ))}
            <path
              d={series(false)}
              stroke="#c2e9db"
              fill="none"
              strokeWidth="3"
            />
            <path
              d={series(true)}
              stroke="#d8ed78"
              fill="none"
              strokeDasharray="7 5"
              strokeWidth="3"
            />
            {seq.map((s, i) => (
              <text key={s.id} x={xp(i)} y="182" textAnchor="middle">
                {s.code}
              </text>
            ))}
          </svg>
          <small>━ Факт　┄ Расчёт по истории</small>
        </div>
        <div>
          <h2>Метод расчёта</h2>
          <p>
            Для каждой смены берём среднее годного выпуска до трёх предыдущих
            полных смен того же станка и изделия.
          </p>
          <p>
            Проверка ретроспективная. При потере связи ошибка за смену
            неизвестна.
          </p>
        </div>
      </div>
      <h2>Проверка по сменам</h2>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              {[
                "Смена",
                "Расчёт, шт",
                "Факт, шт",
                "Отклонение факта, шт",
                "",
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {predictions.map(({ s, p }) => (
              <tr key={s.id}>
                <td>{s.code}</td>
                <td>{fmt(p)}</td>
                <td>{fmt(s.metrics.complete ? s.metrics.good : null)}</td>
                <td>
                  {fmt(
                    s.metrics.complete && p !== null
                      ? s.metrics.good - p
                      : null,
                  )}
                </td>
                <td>
                  <a href={link(s)}>Открыть ↗</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
export function Settings({ user }: { user: User }) {
  return (
    <>
      <h1>Участники и доступ</h1>
      <p>Радуга KDR · {user.display_name} · Мастер</p>
      <div className="machine-grid">
        <div>
          <h2>Текущее членство</h2>
          <div className="line">
            Участник <b>{user.display_name}</b>
          </div>
          <div className="line">
            Роль <b>Мастер</b>
          </div>
          <div className="line">
            Статус <span className="status">Активен</span>
          </div>
        </div>
        <div>
          <h2>Область доступа</h2>
          <p>Пластмассы</p>
          {user.machines.map((m) => (
            <div key={m} className="line">
              {m}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
export function Help() {
  return (
    <>
      <h1>Инструкции</h1>
      <p>Работа со сменами и производственными данными</p>
      <div className="guide-list">
        {[
          [
            "Загрузить CSV",
            "Выберите семь CSV одного набора в разделе «Источники». Проверьте состав в предпросмотре и подтвердите импорт.",
            "sources",
          ],
          [
            "Как считается OEE",
            "Доступность × производительность × качество. В обзоре смены раскройте исходные величины. Для неполной смены итоговый OEE неизвестен.",
            "overview",
          ],
          [
            "Разобрать остановку",
            "Откройте событие, сопоставьте сообщение контроллера с заметкой мастера и запросите анализ. Выберите категорию и сохраните решение.",
            "events",
          ],
          [
            "Доступ к станкам",
            "Доступные станки видны в настройках участника.",
            "settings",
          ],
        ].map(([k, c, r]) => (
          <details key={r}>
            <summary>{k}</summary>
            <p>{c}</p>
            <a href={"#" + r}>Открыть раздел ↗</a>
          </details>
        ))}
      </div>
    </>
  );
}
