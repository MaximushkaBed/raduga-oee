/**
 * Окно сравнения от двух до четырёх смен на экране 02: исходные величины и полнота данных каждой смены
 * (`GET /shifts/{id}/analysis` для каждой, параллельно). Таблица — та же, что в сводке руководителя (экран 16):
 * одна строка — один показатель, неизвестное — «—», у разных изделий сравниваются доли, а не штуки.
 * Первая отмеченная смена — база: у остальных рядом со значением показано изменение к ней.
 *
 * Окно, а не блок под списком: при длинном списке таблица появлялась ниже экрана, и нажатие «Сравнить»
 * выглядело так, будто ничего не произошло. Закрытие окна выбор не снимает — он остаётся в `?cmp=`.
 */
import { useEffect, useRef } from 'react'
import { api, orgUrl } from '../../shared/api'
import type { Analysis } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { ErrorBox, Loading } from '../common'
import { CompareTable } from '../compare/CompareTable'

export function ShiftCompareDialog({
  org,
  ids,
  source,
  onOpen,
  onClose,
}: {
  org: string
  ids: string[]
  source: string
  onOpen: (shiftId: string) => void
  onClose: () => void
}) {
  // ключ-строка, а не массив: новый массив того же выбора на каждой перерисовке перезапускал бы загрузку
  const key = ids.join(',')
  const shifts = useAsync(
    () => Promise.all(key.split(',').map((id) => api.get<Analysis>(orgUrl(org, `/shifts/${id}/analysis`)))),
    [org, key],
  )
  const dialog = useRef<HTMLDialogElement>(null)
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])

  useEffect(() => {
    // как у отчёта ИИ (analytics/ReportDialog.tsx): showModal даёт фокус внутри окна, Esc и недоступную страницу
    const d = dialog.current
    // без showModal (старые браузеры, jsdom) окно просто открыто поверх страницы
    if (d && !d.open) {
      if (typeof d.showModal === 'function') d.showModal()
      else d.setAttribute('open', '')
    }
    const onCancel = () => close.current()
    d?.addEventListener('close', onCancel)
    return () => d?.removeEventListener('close', onCancel)
  }, [])

  // где нет нативного close (jsdom), событие `close` не придёт — сообщаем странице сами
  const hide = () => {
    const d = dialog.current
    if (d && typeof d.close === 'function') d.close()
    else close.current()
  }

  return (
    <dialog ref={dialog} className="modal" aria-labelledby="shift-compare-title">
      <header className="modal-head">
        <h2 id="shift-compare-title">Сравнение смен</h2>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={hide}>
            Закрыть
          </button>
        </div>
      </header>
      <div className="modal-body" aria-live="polite">
        {shifts.error && <ErrorBox error={shifts.error} onRetry={() => void shifts.reload()} />}
        {!shifts.data && !shifts.error && <Loading />}
        {shifts.data && (
          // таблица шире телефона прокручивается сама, шапка окна с «Закрыть» остаётся на месте
          <div className="modal-scroll">
            <CompareTable result={shifts.data} source={source} onOpen={onOpen} />
          </div>
        )}
      </div>
    </dialog>
  )
}
