import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { qs } from '../shared/api'
import { int, minutes, pct } from '../shared/format'
import { IconArrow, IconSpark } from '../shared/icons'
import type { Analysis } from '../shared/types'

function answer(question: string, a: Analysis) {
  const m = a.metrics
  const q = question.toLocaleLowerCase('ru')
  if (/нет связи|покрыти|сигнал/.test(q))
    return `Без связи ${minutes(m.no_signal_seconds)}. ${m.open ? 'Смена ещё идёт.' : 'Покрытие планового времени — ' + pct(m.coverage) + '.'}`
  if (/останов|просто/.test(q))
    return `Зарегистрировано остановок: ${a.events.length}. Простой — ${minutes(m.stop_seconds)}, из них на проверке ${minutes(a.downtime_by_category_seconds.pending)}.`
  if (/замедл|цикл|темп/.test(q))
    return `Участков замедления: ${a.episodes.length}. Норматив цикла — ${m.ideal_cycle_s} с.${a.episodes[0] ? ' Средний цикл на первом участке — ' + a.episodes[0].avg_duration_s.toLocaleString('ru-RU', {maximumFractionDigits: 2}) + ' с.' : ''}`
  if (/брак|качеств/.test(q))
    return m.rejected == null ? 'Сводки качества пока нет.' : `По сводке качества зарегистрировано брака: ${int(m.rejected)} шт. Всего зарегистрировано изделий: ${int(m.produced)}.`
  if (/oee|оее|эффектив/.test(q))
    return m.oee == null ? 'Для итогового OEE недостаточно данных.' : `OEE — ${pct(m.oee)}. Доступность — ${pct(m.availability)}, производительность — ${pct(m.performance)}, качество — ${pct(m.quality)}.`
  if (/задани|план|годн|выпуск|выполн/.test(q)) {
    if (!m.complete) return m.open ? 'Смена идёт. Итог по заданию появится после закрытия смены и получения сводки качества.' : `Зарегистрировано годных изделий: ${int(m.good)}. Итог за смену неизвестен.`
    return `Годных ${int(m.good)} при задании ${int(m.target_good)}. ${m.shortfall ? 'Недовыпуск — ' + int(m.shortfall) + ' шт.' : 'Задание выполнено.'}`
  }
  return 'Доступны данные о задании, OEE, остановках, замедлениях, качестве и связи.'
}

export function ShiftAssistant({ a, question, onQuestion, close, compare }: {
  a: Analysis; question: string; onQuestion: (v: string) => void; close: () => void; compare: boolean
}) {
  const [draft, setDraft] = useState('')
  const { source, shift_id } = a.context
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => { closeButton.current?.focus() }, [])
  return <aside onKeyDown={e => { if (e.key === 'Escape') close() }} className="shift-assistant" aria-label="Помощник по смене">
    <header className="lookup-head"><h2><IconSpark /> Помощник по смене</h2><button ref={closeButton} className="tool-icon" onClick={close} aria-label="Закрыть помощника">×</button></header>
    <small className="muted">{a.context.shift} · {a.context.machine} · {a.context.source_title}</small>
    <div className="assistant-question">{question}</div>
    <p aria-live="polite" className="assistant-answer">{answer(question, a)}</p>
    <div className="assistant-facts">
      <Link to={'/events' + qs({source, shift: shift_id, status: 'all'})}><i className="dot dot-stop" /> Остановки <b>{minutes(a.metrics.stop_seconds)} ›</b></Link>
      {a.episodes.length > 0 && <Link to={'/shifts/' + shift_id + '/cycles' + qs({source, episode: '1'})}><i className="dot dot-slow" /> Замедления <b>{a.episodes.length} ›</b></Link>}
      <button onClick={() => onQuestion('Сколько брака?')}><i className="dot dot-scrap" /> Брак <b>{int(a.metrics.rejected)} шт ›</b></button>
    </div>
    {compare && a.metrics.complete && a.episodes.length > 0 && <Link className="link" to={'/scenarios/compare' + qs({source, shift: shift_id})}>Что, если убрать замедления? <IconArrow /></Link>}
    <form onSubmit={e => { e.preventDefault(); if (draft.trim()) { onQuestion(draft.trim()); setDraft('') } }}>
      <label htmlFor="shift-question">Спросить о показателях смены</label>
      <div><input id="shift-question" value={draft} onChange={e => setDraft(e.target.value)} placeholder="Например, какой OEE?" maxLength={300} /><button className="btn btn-primary" disabled={!draft.trim()} aria-label="Отправить вопрос">↑</button></div>
    </form>
  </aside>
}
