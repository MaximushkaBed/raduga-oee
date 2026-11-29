/**
 * Подписи экрана 03: строка очереди, статус разбора, свидетельства и блок анализа ИИ.
 * Статусы вычисляет сервер — здесь проверяется только, как они показываются мастеру.
 */
import { describe, expect, it } from 'vitest'
import {
  controllerMessage,
  makeAssessment,
  makeDecision,
  makeEventRow,
  masterNote,
  runningAssessment,
} from '../../test/data/events'
import {
  aiStatusShort,
  assessmentHistoryStatus,
  assessmentInputHint,
  assessmentTitle,
  DEFAULT_FILTER,
  evidenceAuthor,
  evidenceWhen,
  FILTERS,
  queueCategorySuffix,
  queueSubtitle,
  reviewTitle,
  reviewTone,
} from './labels'

describe('фильтры очереди', () => {
  it('порядок и подписи — как в макете экрана 03', () => {
    expect(FILTERS.map(([, label]) => label)).toEqual(['На проверке', 'Нужно уточнить', 'Подтверждены', 'Все'])
  })

  it('по умолчанию открывается непроверенное', () => {
    expect(DEFAULT_FILTER).toBe('pending')
    expect(FILTERS.map(([k]) => k)).toContain(DEFAULT_FILTER)
  })
})

describe('aiStatusShort', () => {
  it.each([
    ['Анализ выполняется…', runningAssessment()],
    ['Ошибка анализа', makeAssessment({ status: 'error' })],
    ['Недостаточно свидетельств', makeAssessment({ status: 'insufficient_evidence' })],
    ['ИИ: нужно уточнить', makeAssessment({ status: 'needs_clarification' })],
    ['Предложение ИИ', makeAssessment()],
  ])('«%s»', (label, assessment) => {
    expect(aiStatusShort(makeEventRow({ assessment }))).toBe(label)
  })
})

describe('reviewTitle и reviewTone', () => {
  it.each([
    ['confirmed', 'Подтверждено', 'ok'],
    ['needs_clarification', 'Нужно уточнить', 'warn'],
    ['needs_review', 'Нужен пересмотр', 'warn'],
    ['pending', 'На проверке', 'pending'],
  ])('%s → «%s», тон %s', (status, title, tone) => {
    expect(reviewTitle(status)).toBe(title)
    expect(reviewTone(status)).toBe(tone)
  })

  it('неизвестный статус показывается как «На проверке», а не пустой плашкой', () => {
    expect(reviewTitle('something_new')).toBe('На проверке')
    expect(reviewTone('something_new')).toBe('pending')
  })
})

describe('queueCategorySuffix: категория в строке очереди', () => {
  it('решение мастера важнее предложения ИИ — окончательное решение за мастером', () => {
    const q = makeEventRow({
      assessment: makeAssessment(),
      decision: makeDecision({ category: 'changeover', category_title: 'Переналадка' }),
    })
    expect(queueCategorySuffix(q)).toBe(' · Переналадка')
  })

  it('без решения — категория ИИ', () => {
    expect(queueCategorySuffix(makeEventRow({ assessment: makeAssessment() }))).toBe(' · Поломка')
  })

  it('анализ без категории (идёт или не удался) — ничего', () => {
    expect(queueCategorySuffix(makeEventRow({ assessment: runningAssessment() }))).toBe('')
  })

  it('ни анализа, ни решения — пустая строка', () => {
    expect(queueCategorySuffix(makeEventRow())).toBe('')
  })
})

describe('queueSubtitle', () => {
  it('есть решение — кто решил', () => {
    expect(queueSubtitle(makeEventRow({ assessment: makeAssessment(), decision: makeDecision() }))).toBe(
      'Решение мастера · Мастер Иванов',
    )
  })

  it('есть только анализ — его стадия', () => {
    expect(queueSubtitle(makeEventRow({ assessment: runningAssessment() }))).toBe('Анализ выполняется…')
  })

  it('ничего нет — «Анализ не выполнен»', () => {
    expect(queueSubtitle(makeEventRow())).toBe('Анализ не выполнен')
  })
})

describe('evidenceAuthor', () => {
  it('сообщение контроллера — «Станок», даже если origin не передан', () => {
    expect(evidenceAuthor(controllerMessage({ origin: undefined }))).toBe('Станок')
  })

  it('импортированная запись — «Мастер»', () => {
    expect(evidenceAuthor(masterNote())).toBe('Мастер')
  })

  it('наблюдение, добавленное в системе, — имя автора или «Сотрудник»', () => {
    expect(evidenceAuthor(masterNote({ origin: 'user', author: 'Технолог Ким' }))).toBe('Технолог Ким')
    expect(evidenceAuthor(masterNote({ origin: 'user', author: null }))).toBe('Сотрудник')
  })
})

describe('evidenceWhen', () => {
  it('сообщение станка — момент с секундами', () => {
    expect(evidenceWhen(controllerMessage())).toBe('09:40:07')
  })

  it('запись мастера — интервал без секунд', () => {
    expect(evidenceWhen(masterNote())).toBe('09:41–10:10')
  })
})

describe('assessmentTitle', () => {
  it('предложение — «Предложение ИИ: категория»', () => {
    expect(assessmentTitle(makeAssessment())).toBe('Предложение ИИ: Поломка')
  })

  it('противоречие — «Нужно уточнить» с вероятной категорией', () => {
    expect(assessmentTitle(makeAssessment({ status: 'needs_clarification' }))).toBe('Нужно уточнить · вероятно Поломка')
  })

  it('противоречие без вероятной категории — просто «Нужно уточнить»', () => {
    expect(assessmentTitle(makeAssessment({ status: 'needs_clarification', category_title: null }))).toBe(
      'Нужно уточнить',
    )
  })

  it('нехватка свидетельств — «Недостаточно свидетельств», без категории', () => {
    expect(assessmentTitle(makeAssessment({ status: 'insufficient_evidence' }))).toBe('Недостаточно свидетельств')
  })
})

describe('assessmentHistoryStatus', () => {
  it('ошибка — её код', () => {
    const a = makeAssessment({ status: 'error', error: { code: 'model_timeout', message: 'Модель не ответила' } })
    expect(assessmentHistoryStatus(a)).toBe('ошибка: model_timeout')
  })

  it('с категорией — статус по-русски и категория', () => {
    expect(assessmentHistoryStatus(makeAssessment())).toBe('предложение: Поломка')
  })

  it('без категории — только статус', () => {
    expect(assessmentHistoryStatus(makeAssessment({ status: 'insufficient_evidence', category_title: null }))).toBe(
      'недостаточно свидетельств',
    )
  })

  it('незнакомый статус — нейтральный текст, а не сырой код', () => {
    const a = makeAssessment({ status: 'archived' as never, category_title: null })
    expect(assessmentHistoryStatus(a)).toBe('Статус: неизвестен')
  })
})

describe('assessmentInputHint', () => {
  it('перечисляет записи, которые получит модель', () => {
    expect(assessmentInputHint([controllerMessage(), masterNote()])).toBe('ctl-101 и note-7')
  })

  it('без свидетельств честно говорит, что список пуст', () => {
    expect(assessmentInputHint([])).toBe('пустой список свидетельств')
  })
})
