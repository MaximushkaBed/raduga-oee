/**
 * Чистая логика предложений сотрудников: тело запроса, отпечаток для ключа идемпотентности,
 * разбор ошибок и подписи списка.
 */
import { describe, expect, it } from 'vitest'
import { ApiError } from '../../shared/api'
import { controllerMessage, makeDecision, makeProposal, masterNote } from '../../test/data/events'
import {
  buildProposalRequest,
  currentEvidence,
  evidenceKey,
  evidenceReference,
  noteRevisedSince,
  proposalAuthor,
  proposalCategoryTitle,
  proposalFailure,
  proposalHeaders,
  proposalSignature,
  proposalStatus,
  referableEvidence,
  referenceSource,
} from './proposals'

const evidence = [controllerMessage(), masterNote()]
const all = new Set(evidence.map(evidenceKey))

describe('evidenceReference', () => {
  it('сообщение станка — вид и номер, заметка — ещё и прочитанная версия', () => {
    expect(evidenceReference(controllerMessage())).toEqual({ kind: 'controller_message', record_id: 'ctl-101' })
    expect(evidenceReference(masterNote({ revision: 2 }))).toEqual({
      kind: 'master_note',
      record_id: 'note-7',
      revision: 2,
    })
  })

  it('заметка без версии не годится для ссылки и не предлагается к отметке', () => {
    const noRevision = masterNote({ revision: undefined })
    expect(evidenceReference(noRevision)).toBeNull()
    expect(referableEvidence([controllerMessage(), noRevision])).toEqual([controllerMessage()])
  })

  it('ключ выбора различает вид: сообщение и заметка могут иметь одинаковый номер', () => {
    expect(evidenceKey(controllerMessage({ record_id: 'X' }))).not.toBe(evidenceKey(masterNote({ record_id: 'X' })))
  })
})

describe('buildProposalRequest', () => {
  it('категория, обрезанный комментарий и отмеченные свидетельства в порядке карточки', () => {
    expect(buildProposalRequest('failure', '  Течь в контуре  ', evidence, all)).toEqual({
      category: 'failure',
      comment: 'Течь в контуре',
      evidence: [
        { kind: 'controller_message', record_id: 'ctl-101' },
        { kind: 'master_note', record_id: 'note-7', revision: 1 },
      ],
    })
  })

  it('пустой комментарий — null, без отметок — пустой список', () => {
    expect(buildProposalRequest('other', '   ', evidence, new Set())).toEqual({
      category: 'other',
      comment: null,
      evidence: [],
    })
  })

  it('отметка записи, которой уже нет в карточке, на сервер не уходит', () => {
    const r = buildProposalRequest('other', '', [controllerMessage()], all)
    expect(r.evidence).toEqual([{ kind: 'controller_message', record_id: 'ctl-101' }])
  })

  it('заметку исправили, пока форма открыта, — уходит версия, которую показывает карточка', () => {
    const r = buildProposalRequest('other', '', [masterNote({ revision: 3 })], all)
    expect(r.evidence).toEqual([{ kind: 'master_note', record_id: 'note-7', revision: 3 }])
  })
})

describe('proposalSignature', () => {
  const base = buildProposalRequest('failure', 'Течь', evidence, all)

  it('порядок ссылок не меняет отпечаток — сервер тоже его не учитывает', () => {
    expect(proposalSignature({ ...base, evidence: [...base.evidence].reverse() })).toBe(proposalSignature(base))
  })

  it('другая категория, комментарий, набор ссылок или версия заметки — другой отпечаток', () => {
    const sig = proposalSignature(base)
    expect(proposalSignature({ ...base, category: 'other' })).not.toBe(sig)
    expect(proposalSignature({ ...base, comment: null })).not.toBe(sig)
    expect(proposalSignature({ ...base, evidence: base.evidence.slice(0, 1) })).not.toBe(sig)
    expect(
      proposalSignature(
        buildProposalRequest('failure', 'Течь', [controllerMessage(), masterNote({ revision: 2 })], all),
      ),
    ).not.toBe(sig)
  })

  it('пробелы по краям комментария не меняют отпечаток', () => {
    expect(proposalSignature(buildProposalRequest('failure', ' Течь ', evidence, all))).toBe(proposalSignature(base))
  })

  it('заголовок — Idempotency-Key', () => {
    expect(proposalHeaders('k-1')).toEqual({ 'Idempotency-Key': 'k-1' })
  })
})

describe('proposalFailure', () => {
  it('нет связи — ключ сохраняется, текст обещает, что повтор не задвоит предложение', () => {
    const f = proposalFailure(new ApiError(0, 'network', 'Нет связи с сервером.'))
    expect(f).toEqual({
      msg: 'Нет связи с сервером. Повторная отправка не создаст второе предложение.',
      refresh: false,
      resetKey: false,
    })
  })

  it('ошибка сервера 5xx — тоже повтор с прежним ключом', () => {
    expect(proposalFailure(new ApiError(502, 'error', 'Ошибка 502')).resetKey).toBe(false)
  })

  it('409 idempotency_conflict — новый ключ и предложение обновить карточку', () => {
    const f = proposalFailure(
      new ApiError(409, 'idempotency_conflict', 'С этим ключом уже сохранено другое предложение.'),
    )
    expect(f.resetKey).toBe(true)
    expect(f.refresh).toBe(true)
    expect(f.msg).toMatch(/Обновите карточку/)
  })

  it('422 invalid_evidence — текст сервера и просьба перечитать свидетельства', () => {
    const f = proposalFailure(new ApiError(422, 'invalid_evidence', 'Выберите действующие свидетельства.'))
    expect(f).toEqual({
      msg: 'Выберите действующие свидетельства. Свидетельства могли измениться — обновите карточку и отметьте их заново.',
      refresh: true,
      resetKey: true,
    })
  })

  it('403 — текст сервера и обновление: права могли смениться, форма тогда исчезнет', () => {
    expect(proposalFailure(new ApiError(403, 'forbidden', 'Недостаточно прав.'))).toEqual({
      msg: 'Недостаточно прав.',
      refresh: true,
      resetKey: true,
    })
  })

  it('прочая проверка полей — текст сервера без обновления', () => {
    expect(proposalFailure(new ApiError(422, 'validation_error', 'Комментарий слишком длинный.'))).toEqual({
      msg: 'Комментарий слишком длинный.',
      refresh: false,
      resetKey: true,
    })
  })

  it('не ApiError — общий текст, ключ сохраняется', () => {
    expect(proposalFailure(new Error('boom'))).toEqual({
      msg: 'Не удалось отправить предложение.',
      refresh: false,
      resetKey: false,
    })
  })
})

describe('подписи предложений', () => {
  it('категория по-русски, неизвестный код — как есть', () => {
    expect(proposalCategoryTitle('material_wait')).toBe('Ожидание сырья')
    expect(proposalCategoryTitle('mystery')).toBe('mystery')
  })

  it('автор — имя от сервера, пустое — «Сотрудник»', () => {
    expect(proposalAuthor(makeProposal())).toBe('Дмитрий Соколов')
    expect(proposalAuthor(makeProposal({ author: '' }))).toBe('Сотрудник')
  })

  it('соотношение с решением мастера: ждёт, совпадает, другая причина', () => {
    const p = makeProposal({ category: 'failure' })
    expect(proposalStatus(p, null)).toEqual({ title: 'Ждёт решения мастера', tone: 'pending' })
    expect(proposalStatus(p, makeDecision({ category: 'failure' }))).toEqual({
      title: 'Совпадает с решением мастера',
      tone: 'ok',
    })
    expect(proposalStatus(p, makeDecision({ category: 'changeover' })).title).toBe('В решении мастера — другая причина')
  })

  it('источник ссылки: станок, автор наблюдения, журнал мастера; исчезнувшая заметка — «Заметка»', () => {
    const msg = { kind: 'controller_message', record_id: 'ctl-101' } as const
    const note = { kind: 'master_note', record_id: 'note-7', revision: 1 } as const
    expect(referenceSource(msg, undefined)).toBe('Станок')
    expect(referenceSource(note, masterNote())).toBe('Мастер')
    expect(referenceSource(note, masterNote({ origin: 'user', author: 'Дмитрий Соколов' }))).toBe('Дмитрий Соколов')
    expect(referenceSource(note, undefined)).toBe('Заметка')
  })

  it('действующая запись ищется по виду и номеру; пометка о правке — только при другой версии', () => {
    const note = { kind: 'master_note', record_id: 'note-7', revision: 1 } as const
    expect(currentEvidence(note, evidence)).toEqual(masterNote())
    expect(currentEvidence({ kind: 'controller_message', record_id: 'note-7' }, evidence)).toBeUndefined()
    expect(noteRevisedSince(note, masterNote())).toBe(false)
    expect(noteRevisedSince(note, masterNote({ revision: 2 }))).toBe(true)
    expect(noteRevisedSince(note, undefined)).toBe(false)
  })
})
