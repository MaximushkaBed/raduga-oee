/**
 * Правила экрана 04 без JSX: тела запросов наблюдений, перевод времени формы в ISO по Алматы,
 * подписи записей и таблицы циклов.
 */
import { describe, expect, it } from 'vitest'
import { at, cycleRun } from '../../test/fixtures'
import { episodeControllerMessage, userNote } from '../../test/data/episode'
import {
  buildNoteRequest,
  buildRevisionRequest,
  canSaveRevision,
  cavitiesLabel,
  episodeEvidenceAuthor,
  episodeEvidenceWhen,
  hms,
  SHOWN,
  toIso,
  visibleCycles,
} from './notes'

describe('toIso: время из поля формы → ISO на дату смены', () => {
  it('ЧЧ:ММ дополняется секундами :00 — поле type="time" без секунд отдаёт пять символов', () => {
    expect(toIso('2026-11-01', '08:43')).toBe('2026-11-01T08:43:00+05:00')
  })

  it('ЧЧ:ММ:СС остаётся как есть', () => {
    expect(toIso('2026-11-01', '09:23:30')).toBe('2026-11-01T09:23:30+05:00')
  })

  it('смещение всегда +05:00: в поясе Алматы нет летнего времени, поэтому и летом то же', () => {
    expect(toIso('2026-07-15', '12:00')).toBe('2026-07-15T12:00:00+05:00')
  })

  it('результат — тот же момент, что видит пользователь на заводе, независимо от пояса браузера', () => {
    expect(new Date(toIso('2026-11-01', '08:43:30')).toISOString()).toBe('2026-11-01T03:43:30.000Z')
  })

  it('граница суток 00:00 не «уезжает» на соседний день', () => {
    expect(toIso('2026-11-02', '00:00')).toBe('2026-11-02T00:00:00+05:00')
  })
})

describe('hms', () => {
  it('время с секундами по Алматы — так контроллер передаёт завершение цикла', () => {
    expect(hms('2026-11-01T03:44:10Z')).toBe('08:44:10')
  })

  it('совместим с полем формы: hms → toIso возвращает исходный момент', () => {
    const iso = at('08:43:30')
    expect(toIso('2026-11-01', hms(iso))).toBe(iso)
  })
})

describe('buildNoteRequest', () => {
  it('переводит оба края интервала в ISO на дату смены и передаёт смену и текст', () => {
    expect(buildNoteRequest('shift-s01', '2026-11-01', '08:43', '09:23:30', 'Форма перегрелась')).toEqual({
      shift_id: 'shift-s01',
      start: '2026-11-01T08:43:00+05:00',
      end: '2026-11-01T09:23:30+05:00',
      comment: 'Форма перегрелась',
    })
  })

  it('интервал не проверяет и не меняет местами — это делает сервер (он знает границы смены)', () => {
    const r = buildNoteRequest('s', '2026-11-01', '10:00', '09:00', 'x')
    expect(r.start).toBe('2026-11-01T10:00:00+05:00')
    expect(r.end).toBe('2026-11-01T09:00:00+05:00')
  })
})

describe('buildRevisionRequest', () => {
  it('передаёт текст и ожидаемую ревизию — защита от перезаписи параллельной правки', () => {
    expect(buildRevisionRequest('Новый текст', 2)).toEqual({ comment: 'Новый текст', expected_revision: 2 })
  })

  it('без известной ревизии поле остаётся undefined и не попадает в JSON', () => {
    const body = buildRevisionRequest('x', undefined)
    expect(JSON.parse(JSON.stringify(body))).toEqual({ comment: 'x' })
  })
})

describe('canSaveRevision', () => {
  it('можно, если текст изменился и непустой', () => {
    expect(canSaveRevision('новый', 'старый', false)).toBe(true)
  })

  it('нельзя без изменений — иначе появилась бы пустая версия', () => {
    expect(canSaveRevision('старый', 'старый', false)).toBe(false)
  })

  it('нельзя, если остались одни пробелы', () => {
    expect(canSaveRevision('   ', 'старый', false)).toBe(false)
  })

  it('нельзя во время сохранения — защита от двойного нажатия', () => {
    expect(canSaveRevision('новый', 'старый', true)).toBe(false)
  })
})

describe('episodeEvidenceAuthor', () => {
  it('сообщение контроллера — «Станок»', () => {
    expect(episodeEvidenceAuthor(episodeControllerMessage())).toBe('Станок')
  })

  it('наблюдение, добавленное в системе, — имя автора', () => {
    expect(episodeEvidenceAuthor(userNote())).toBe('Оператор Петрова')
  })

  it('наблюдение без имени автора — «Сотрудник», а не пустая строка', () => {
    expect(episodeEvidenceAuthor(userNote({ author: null }))).toBe('Сотрудник')
  })

  it('импортированная запись мастера — «Мастер (журнал)»: она пришла из файла, а не из системы', () => {
    expect(episodeEvidenceAuthor(userNote({ origin: 'import', author: 'кто-то' }))).toBe('Мастер (журнал)')
  })
})

describe('episodeEvidenceWhen', () => {
  it('сообщение станка — момент с секундами', () => {
    expect(episodeEvidenceWhen(episodeControllerMessage())).toBe('08:44:02')
  })

  it('запись об интервале — «ЧЧ:ММ–ЧЧ:ММ»', () => {
    expect(episodeEvidenceWhen(userNote())).toBe('08:43–09:23')
  })
})

describe('cavitiesLabel: склонение числа гнёзд', () => {
  it.each([
    [1, '1 гнездо'],
    [2, '2 гнезда'],
    [4, '4 гнезда'],
    [5, '5 гнезд'],
    [11, '11 гнезд'],
    [12, '12 гнезд'],
    [14, '14 гнезд'],
    [21, '21 гнездо'],
    [22, '22 гнезда'],
    [0, '0 гнезд'],
  ])('%i → «%s»', (n, label) => {
    expect(cavitiesLabel(n)).toBe(label)
  })
})

describe('visibleCycles', () => {
  const cycles = cycleRun(88, at('08:44:10'), 10, 40)

  it(`свёрнуто — первые ${SHOWN} циклов по порядку`, () => {
    expect(visibleCycles(cycles, false).map((c) => c.no)).toEqual([88, 89, 90, 91, 92, 93])
  })

  it('развёрнуто — все циклы', () => {
    expect(visibleCycles(cycles, true)).toHaveLength(10)
  })

  it('циклов меньше лимита — показываются все, без пустых строк', () => {
    expect(visibleCycles(cycles.slice(0, 3), false)).toHaveLength(3)
  })

  it('исходный массив не меняется', () => {
    visibleCycles(cycles, false)
    expect(cycles).toHaveLength(10)
  })
})
