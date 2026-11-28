import { useState } from "react";
import { Detail, fmt, pct } from "./types";
import { Icon } from "./Icons";
export function ShiftAssistant({
  d,
  sid,
  close,
  episode,
}: {
  d: Detail;
  sid: number;
  close: () => void;
  episode: () => void;
}) {
  const [q, Q] = useState("Почему не выполнили задание?"),
    [draft, Draft] = useState("");
  const m = d.metrics;
  const answer = () => {
    const t = q.toLowerCase();
    if (/замедл|ускор|норматив/.test(t))
      return m.counterfactual
        ? `При нормативном цикле и том же качестве ожидается ${fmt(m.counterfactual.expected_good)} годных изделий. Разница с фактом — ${fmt(m.counterfactual.gain)} шт.`
        : "Для расчёта нужны полные данные.";
    if (/останов|просто/.test(t))
      return `Остановок — ${d.events.length}, всего ${fmt(m.stop / 60)} мин. На проверке ${fmt(d.minutes.pending || 0)} мин.`;
    if (/брак|качеств/.test(t))
      return `По сводке ОТК брак — ${fmt(m.rejected)} из ${fmt(m.produced)} зарегистрированных изделий.`;
    if (/oee|оее|эффектив/.test(t))
      return m.complete
        ? `OEE ${pct(m.oee)}. Доступность ${pct(m.availability)}, производительность ${pct(m.performance)}, качество ${pct(m.quality)}.`
        : "Полный OEE неизвестен.";
    if (/план|задани|выпуск|годны/.test(t))
      return m.complete
        ? `Годных ${fmt(m.good)} при задании ${fmt(d.shift.target_good)}. Недовыпуск — ${fmt(m.shortage)} шт.`
        : `Зарегистрировано ${fmt(m.good)} годных. Без связи ${fmt(m.unknown / 60)} мин, итог смены неизвестен.`;
    return "Могу показать выпуск, OEE, простой, брак или расчёт без замедлений по этой смене.";
  };
  return (
    <div className="companion" aria-label="Помощник по смене">
      <div className="dialog-head">
        <h2>
          <Icon name="spark" /> Помощник по смене
        </h2>
        <button aria-label="Закрыть помощника" onClick={close}>
          ×
        </button>
      </div>
      <p>
        {d.shift.shift_id} · {d.shift.machine_id} · Учебный набор
      </p>
      <div className="question">{q}</div>
      <div className="response">
        <span>
          <Icon name="spark" size={20} />
        </span>
        <div className="answer">{answer()}</div>
      </div>
      <div className="factlinks">
        <a href={"#events/" + sid}>
          Остановки <b>{fmt(m.stop / 60)} мин　›</b>
        </a>
        <button disabled={!d.episodes.length} onClick={episode}>
          Замедления <b>{d.episodes.length}　›</b>
        </button>
        <button onClick={() => Q("Какой брак?")}>
          Брак <b>{fmt(m.rejected)} шт　›</b>
        </button>
      </div>
      <div className="assistant-links">
        <a href={"#events/" + sid}>Открыть остановки ↗</a>
        {!!d.episodes.length && (
          <button className="textlink" onClick={episode}>
            Разобрать замедления ↗
          </button>
        )}
      </div>
      <div className="followup">
        <small>Можно спросить ещё</small>
        <button onClick={() => Q("Что, если убрать замедления?")}>
          Что, если убрать замедления?　›
        </button>
        <a href={"#scenarios/" + sid}>Сравнение сценария ↗</a>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) {
            Q(draft.trim());
            Draft("");
          }
        }}
      >
        <label>
          Спросить о смене
          <input
            value={draft}
            onChange={(e) => Draft(e.target.value)}
            placeholder="Выпуск, OEE, остановки…"
          />
        </label>
        <button className="primary" disabled={!draft.trim()}>
          Спросить
        </button>
      </form>
      <small>Справка по показателям выбранной смены</small>
    </div>
  );
}
