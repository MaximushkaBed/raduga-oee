/**
 * Правила решения мастера (ADR-0006): тело запроса с оптимистичной блокировкой, ключ идемпотентности,
 * разбор ошибки сохранения, предвыбор категории ИИ и «следующая на проверке».
 */
import { describe, expect, it } from 'vitest'
import { ApiError } from '../../shared/api'
import { makeAssessment, makeDecision, makeEventRow } from '../../test/data/events'
import {
  buildDecisionRequest,
  choiceDiffers,
  decisionFailure,
  decisionHeaders,
  decisionSignature,
  nextPendingEvent,
  suggestedCategory,
} from './decision'

describe('buildDecisionRequest', () => {
  it('передаёт категорию, комментарий и версию события, которую видел мастер', () => {
    expect(buildDecisionRequest('changeover', 'Меняли форму', 3)).toEqual({
      category: 'changeover',
      comment: 'Меняли форму',
      expected_version: 3,
    })
  })

  it('пустой комментарий уходит как null — в истории не появится пустых кавычек', () => {
    expect(buildDecisionRequest('failure', '', 1).comment).toBeNull()
  })

  it('версия 0 передаётся как есть, а не теряется как «ложное» значение', () => {
    expect(buildDecisionRequest('failure', '', 0).expected_version).toBe(0)
  })
})

describe('decisionHeaders', () => {
  it('кладёт ключ попытки в заголовок Idempotency-Key — повтор не создаст вторую ревизию', () => {
    expect(decisionHeaders('k-123')).toEqual({ 'Idempotency-Key': 'k-123' })
  })
})

describe('decisionFailure', () => {
  it('409 — конфликт версий: мастеру нужно «Обновить данные»', () => {
    const f = decisionFailure(new ApiError(409, 'version_conflict', 'Событие изменилось.'))
    expect(f).toEqual({ msg: 'Событие изменилось.', conflict: true, resetKey: true })
  })

  it('другие ошибки сервера — текст сервера, без конфликта', () => {
    expect(decisionFailure(new ApiError(403, 'forbidden', 'Нет права подтверждать.'))).toEqual({
      msg: 'Нет права подтверждать.',
      conflict: false,
      resetKey: false,
    })
  })

  it('сетевая ошибка (status 0) — не конфликт: ключ сохраняется для повтора', () => {
    const f = decisionFailure(new ApiError(0, 'network', 'Нет связи с сервером.'))
    expect(f.conflict).toBe(false)
    expect(f.resetKey).toBe(false)
  })

  it('409 idempotency_conflict — свой понятный текст и новый ключ для следующей отправки', () => {
    const f = decisionFailure(new ApiError(409, 'idempotency_conflict', 'С этим ключом уже принято другое решение.'))
    expect(f.resetKey).toBe(true)
    expect(f.conflict).toBe(true)
    expect(f.msg).toMatch(/Первая отправка этого решения уже дошла до сервера/)
  })

  it('не ApiError — общий текст, а не «undefined» или текст исключения', () => {
    expect(decisionFailure(new TypeError('boom'))).toEqual({
      msg: 'Не удалось сохранить решение.',
      conflict: false,
      resetKey: false,
    })
  })
})

describe('suggestedCategory: что предвыбрать из анализа ИИ', () => {
  it('нет анализа — ничего', () => {
    expect(suggestedCategory(null)).toBeNull()
  })

  it('предложение — его категория', () => {
    expect(suggestedCategory(makeAssessment())).toBe('failure')
  })

  it('«нужно уточнить» — вероятная категория тоже предвыбирается', () => {
    expect(suggestedCategory(makeAssessment({ status: 'needs_clarification', category: 'material_wait' }))).toBe(
      'material_wait',
    )
  })

  it.each(['running', 'error', 'insufficient_evidence'] as const)('«%s» — предлагать нечего', (status) => {
    expect(suggestedCategory(makeAssessment({ status, category: 'failure' }))).toBeNull()
  })
})

describe('choiceDiffers', () => {
  it('ничего не выбрано — не отличается', () => {
    expect(choiceDiffers(null, null, 'failure')).toBe(false)
  })

  it('без решения сравнивается с предложением ИИ', () => {
    expect(choiceDiffers('failure', null, 'failure')).toBe(false)
    expect(choiceDiffers('changeover', null, 'failure')).toBe(true)
  })

  it('сохранённое решение важнее предложения ИИ', () => {
    const current = makeDecision({ category: 'changeover' })
    expect(choiceDiffers('changeover', current, 'failure')).toBe(false)
    expect(choiceDiffers('failure', current, 'failure')).toBe(true)
  })

  it('ни решения, ни предложения — любой выбор отличается: нужен комментарий', () => {
    expect(choiceDiffers('other', null, null)).toBe(true)
  })
})

describe('nextPendingEvent', () => {
  const a = makeEventRow({ id: 'A', review_status: 'confirmed' })
  const b = makeEventRow({ id: 'B', review_status: 'pending' })
  const c = makeEventRow({ id: 'C', review_status: 'needs_clarification' })

  it('первое неподтверждённое событие очереди, кроме текущего', () => {
    expect(nextPendingEvent([a, b, c], 'B')?.id).toBe('C')
  })

  it('«нужно уточнить» и «нужен пересмотр» тоже ждут мастера', () => {
    expect(nextPendingEvent([a, c], 'A')?.id).toBe('C')
    expect(nextPendingEvent([a, makeEventRow({ id: 'D', review_status: 'needs_review' })], 'A')?.id).toBe('D')
  })

  it('подтверждённые пропускаются', () => {
    expect(nextPendingEvent([a, b], 'X')?.id).toBe('B')
  })

  it('все подтверждены или осталось только текущее — кнопки нет', () => {
    expect(nextPendingEvent([a], 'X')).toBeUndefined()
    expect(nextPendingEvent([b], 'B')).toBeUndefined()
    expect(nextPendingEvent([], 'B')).toBeUndefined()
  })
})

describe('decisionSignature и обрезка комментария', () => {
  it('комментарий обрезается как на сервере: пробелы по краям не меняют решение', () => {
    expect(buildDecisionRequest('failure', '  Течь  ', 1).comment).toBe('Течь')
    expect(buildDecisionRequest('failure', '   ', 1).comment).toBeNull()
  })

  it('то же решение — тот же отпечаток; другая причина, комментарий или версия — другой', () => {
    const base = decisionSignature(buildDecisionRequest('failure', 'Течь', 1))
    expect(decisionSignature(buildDecisionRequest('failure', ' Течь ', 1))).toBe(base)
    expect(decisionSignature(buildDecisionRequest('material', 'Течь', 1))).not.toBe(base)
    expect(decisionSignature(buildDecisionRequest('failure', 'Другая', 1))).not.toBe(base)
    expect(decisionSignature(buildDecisionRequest('failure', 'Течь', 2))).not.toBe(base)
  })
})
