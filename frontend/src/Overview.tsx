import { ShiftAssistant } from "./ShiftAssistant";
import { Icon } from "./Icons";
import { useRef, useState } from "react";
import { ShiftChart, EpisodeDialog } from "./ShiftChart";
import {
  Detail,
  ShiftRef,
  fmt,
  pct,
  time,
  labels,
  localDate,
  dateLabel,
} from "./types";
export function Overview({
  d,
  open,
  sid,
  shifts,
}: {
  d: Detail;
  sid: number;
  shifts: ShiftRef[];
  open: (id: string) => void;
}) {
  const { shift: s, metrics: m } = d;
  const [id, setId] = useState(0),
    [assistant, Assistant] = useState(false);
  const episodes = d.episodes || [],
    selected = episodes.find((e) => e.id === id);
  const formula = useRef<HTMLDetailsElement>(null);
  const byMachine = shifts.filter((r) => r.machine === s.machine_id);
  const day = localDate(s.start);
  const unknown = d.states.filter((r) => r.state === "NO_SIGNAL");
  return (
    <div className={assistant ? "shift-work with-helper" : "shift-work"}>
      <div className="shift-main">
        <div className="heading">
          <div>
            <h1>Обзор производства</h1>
            <p>
              Смена {s.shift_id} ·{" "}
              {m.complete ? "завершена" : "частичные данные"} · {s.product}
            </p>
          </div>
          <div className="shift-context">
            <select
              aria-label="Уровень обзора и станок"
              value={s.machine_id}
              onChange={(e) => {
                if (e.target.value === "all") {
                  location.hash = "machines";
                  return;
                }
                const options = shifts.filter(
                  (r) => r.machine === e.target.value,
                );
                const match =
                  options.find((r) => localDate(r.start) === day) || options[0];
                if (match) location.hash = "shift/" + match.id;
              }}
            >
              <option value="all">По станкам</option>
              {[...new Set(shifts.map((r) => r.machine))].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <label className="date-chip">
              <Icon name="shifts" size={15} />
              <select
                aria-label="Дата и смена"
                value={sid}
                onChange={(e) => (location.hash = "shift/" + e.target.value)}
              >
                {byMachine.map((r) => (
                  <option key={r.id} value={r.id}>
                    {dateLabel(r.start)}
                    {byMachine.filter(
                      (x) => localDate(x.start) === localDate(r.start),
                    ).length > 1
                      ? " · " + r.code
                      : ""}
                  </option>
                ))}
              </select>
            </label>
            <a href="#sources">
              <i />
              Учебный набор
            </a>
          </div>
        </div>
        {selected && (
          <EpisodeDialog
            sid={sid}
            episodes={episodes}
            selected={selected}
            onChange={setId}
            close={() => setId(0)}
          />
        )}
        {!!unknown.length && (
          <div className="missing-banner">
            {fmt(m.unknown / 60)} минут без связи ·{" "}
            {unknown.map((r) => time(r.start) + "–" + time(r.end)).join(", ")}
          </div>
        )}
        <section className={"kpis " + (!m.complete ? "partial" : "")}>
          {(m.complete
            ? [
                [
                  "Выполнение задания",
                  pct(m.fulfillment),
                  "План " + fmt(s.target_good) + " шт",
                ],
                [
                  m.complete ? "Годные изделия" : "Наблюдаемые годные",
                  fmt(m.good),
                  m.complete
                    ? "Недовыпуск " + fmt(m.shortage) + " шт"
                    : "Наблюдаемый выпуск " + fmt(m.produced) + " шт",
                ],
                [
                  "OEE",
                  pct(m.oee),
                  m.complete
                    ? [m.availability, m.performance, m.quality]
                        .map(pct)
                        .join(" × ")
                    : "Неполное покрытие",
                ],
                [
                  "Брак",
                  fmt(m.rejected) + " шт",
                  m.produced
                    ? pct(m.rejected / m.produced) + " выпуска"
                    : "По сводке ОТК",
                ],
              ]
            : [
                [
                  "Наблюдаемые годные",
                  fmt(m.good),
                  "По зарегистрированным циклам",
                ],
                ["Целевой выпуск", fmt(s.target_good), "Задание смены"],
                ["OEE", "—", "Недостаточно данных"],
                ["Брак", fmt(m.rejected) + " шт", "В наблюдаемой части"],
                ["Покрытие данными", pct(m.coverage), "Планового времени"],
              ]
          ).map(([a, b, c]) => (
            <div key={a}>
              <small>{a}</small>
              {a === "OEE" ? (
                <button
                  className="kpi-button"
                  aria-label="Как рассчитан OEE"
                  onClick={() => {
                    if (formula.current) {
                      formula.current.open = true;
                      formula.current.scrollIntoView({ block: "center" });
                    }
                  }}
                >
                  <strong>{b}</strong>
                </button>
              ) : (
                <strong>{b}</strong>
              )}
              <small>{c}</small>
            </div>
          ))}
        </section>
        <div className="grid">
          <section>
            <ShiftChart d={d} onEpisode={setId} openStop={open} />
          </section>
          {!assistant && (
            <section className="insights">
              {episodes.length > 0 && (
                <div className="attention">
                  <small>Требует внимания</small>
                  <h2>В смене снижался темп</h2>
                  <p>
                    Средний цикл на первом участке —{" "}
                    {fmt(episodes[0].mean_cycle_s)} с при нормативе{" "}
                    {fmt(s.ideal_cycle_s)} с.
                  </p>
                  <button
                    className="textlink"
                    onClick={() => setId(episodes[0].id)}
                  >
                    Разобрать замедления ↗
                  </button>
                </div>
              )}
              <h2>{m.complete ? "Структура потерь" : "Покрытие данными"}</h2>
              {m.complete ? (
                <>
                  <p>От теоретического максимума {fmt(m.maximum)} шт</p>
                  {m.speed_loss !== null &&
                    m.speed_loss >= 0 &&
                    m.maximum > m.good && (
                      <div className="lossbar" aria-hidden="true">
                        {[m.stop_loss, m.speed_loss, m.rejected].map((v, i) => (
                          <i key={i} style={{ flex: v || 0 }} />
                        ))}
                      </div>
                    )}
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
                    Всего <b>{fmt(m.maximum - m.good)} шт</b>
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
              <button
                className="helper-trigger"
                onClick={() => Assistant(true)}
              >
                <Icon name="spark" size={16} /> Помощник по смене
              </button>
            </section>
          )}
        </div>
        <section>
          <div className="dialog-head">
            <h2>
              Остановки <small className="count">{d.events.length}</small>
            </h2>
            <a href={"#events/" + sid}>Все события ↗</a>
          </div>
          <div className="eventcols">
            <span>Интервал</span>
            <span>Длительность</span>
            <span>Вероятная причина</span>
            <span>Решение</span>
            <span />
          </div>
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
              <span>
                {e.analysis?.result?.category
                  ? labels[e.analysis.result.category]
                  : e.analysis?.result?.conflict
                    ? "Нужно уточнить"
                    : "Нет оценки"}
              </span>
              <span className={"status " + (!e.history.length ? "warn" : "")}>
                {labels[e.history[0]?.category || "pending"]}
              </span>
              <span aria-label="Разобрать">›</span>
            </button>
          ))}
          <small>
            {fmt(s.planned_seconds / 60)} мин план · {fmt(m.run / 60)} мин
            работа · {fmt(m.stop / 60)} мин простой
          </small>
          <p>
            {Object.entries(d.minutes)
              .map(([k, v]) => labels[k] + " · " + fmt(v) + " мин")
              .join("　/　")}
          </p>
        </section>
        <section>
          <details ref={formula}>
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
                {fmt(s.ideal_cycle_s)} с. Сохраняем фактические интервалы работы
                и долю годных {pct(m.quality)}.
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
      </div>
      {assistant && (
        <ShiftAssistant
          d={d}
          sid={sid}
          close={() => Assistant(false)}
          episode={() => setId(1)}
        />
      )}
    </div>
  );
}
