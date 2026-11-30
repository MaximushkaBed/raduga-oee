/** Общие правила показа пояснений. Сервер повторно проверяет право на конкретный станок. */
import { ApiError, qs } from './api'
import { int, minutes, pct } from './format'
import { plural } from './plural'
import type { Capabilities, ScreenCheck } from './types'

export function canExplain(caps: Pick<Capabilities, 'permissions'> | null, machine: string): boolean {
  return caps?.permissions['ai.ask']?.machines.includes(machine) ?? false
}

export function explanationErrorText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Не удалось получить пояснение.'
  if (e.code === 'not_configured') return 'ИИ на этом стенде не подключён.'
  if (e.code === 'rate_limited') return 'Модель сейчас перегружена. Попробуйте ещё раз через минуту.'
  if (e.code === 'connection_error') return 'Нет связи с моделью. Попробуйте ещё раз.'
  if (e.code === 'invalid_output') return 'Модель ответила не по правилам. Получите новое пояснение или откройте смену.'
  return e.message
}

/** Есть ли право на консультацию хоть по одному станку — для экранов по нескольким станкам. */
export function canExplainAny(caps: Pick<Capabilities, 'permissions'> | null): boolean {
  return caps?.permissions['ai.ask']?.any ?? false
}

/**
 * Подключена ли модель на стенде. Старый сервер без поля `ai` — считаем подключённой:
 * окончательный ответ даст сам POST (503 not_configured).
 */
export function aiConfigured(caps: Pick<Capabilities, 'ai'> | null): boolean {
  return caps?.ai?.configured ?? true
}

/** Как проверка выглядит в блоке пояснения: ссылка, подпись и основание из чисел сервера. */
export interface CheckView {
  key: string
  href: string
  text: string
  basis: string
}

const SCREEN_ACTIONS: Record<ScreenCheck['action'], string> = {
  timeline: 'Посмотреть ход смены',
  stops: 'Разобрать остановки смены',
  output: 'Сверить выпуск и брак с заданием',
  signal: 'Проверить интервалы без связи',
  episode: 'Открыть эпизод замедления',
  cause: 'Открыть смену с этой причиной',
  finding: 'Открыть смену с этой закономерностью',
}

/** Ссылка проверки: очередь остановок смены, эпизод в панели обзора или нужная вкладка смены. */
export function screenCheckHref(check: ScreenCheck, source: string): string {
  if (check.action === 'stops') return `/events${qs({ source, shift: check.shift_id, status: 'all' })}`
  const panel = check.action === 'episode' && check.episode ? `episode:${check.episode}` : undefined
  const tab = check.action === 'output' ? 'output' : panel ? undefined : 'states'
  return `/shifts/${encodeURIComponent(check.shift_id)}${qs({ source, tab, panel })}`
}

/** Основание проверки — только числа из `basis`, которые посчитал сервер; интерфейс их лишь форматирует. */
export function screenCheckBasis({ action, basis: b }: ScreenCheck): string {
  const n = (key: string) => (typeof b[key] === 'number' ? (b[key] as number) : null)
  switch (action) {
    case 'signal':
      return `Без связи ${minutes(n('no_signal_seconds'))}`
    case 'stops':
      return `Простой ${minutes(n('stop_seconds'))} · на проверке ${int(n('pending_events'))}`
    case 'output': {
      const good = `${b.complete === false ? 'Годные по учтённой части' : 'Годные'} ${int(n('good'))} из ${int(n('target_good'))}`
      return 'rejected' in b ? `${good} · брак ${int(n('rejected'))} шт` : good
    }
    case 'episode':
      return `Потери ${minutes(n('loss_seconds'))} · ${int(n('loss_units'))} шт · ${int(n('cycles'))} ${plural(n('cycles') ?? 0, 'цикл', 'цикла', 'циклов')}`
    case 'cause':
      return `${minutes(n('seconds'))} · ${pct(n('share'))} простоя · ${int(n('shifts'))} ${plural(n('shifts') ?? 0, 'смена', 'смены', 'смен')}`
    case 'finding': {
      const from = n('from_hour')
      const to = n('to_hour')
      const hours = from === to ? `${int(from)}-й час смены` : `${int(from)}–${int(to)}-й час смены`
      return `${hours} · ${pct(n('share'))} минут · в ${int(n('shifts_in_window'))} из ${int(n('shifts_total'))} смен`
    }
    case 'timeline':
      if (b.open === true) return 'Смена идёт'
      if (b.complete === false) return 'Неполные данные'
      if ('complete' in b) return 'Смена завершена'
      return `Простой ${minutes(n('stop_seconds'))} · без связи ${minutes(n('no_signal_seconds'))}`
  }
}

/** Проверка экрана (день, смена, аналитика) в виде ссылки с основанием. */
export function screenCheckView(check: ScreenCheck, source: string): CheckView {
  return {
    key: `${check.action}:${check.ref}`,
    href: screenCheckHref(check, source),
    text: `${SCREEN_ACTIONS[check.action]} · ${check.title}`,
    basis: screenCheckBasis(check),
  }
}
