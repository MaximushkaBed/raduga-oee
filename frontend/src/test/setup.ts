/**
 * Общая подготовка каждого тестового файла: матчеры jest-dom, очистка DOM после теста, язык ru-RU.
 *
 * Глобалы Vitest не включены (`globals: false`), поэтому автоочистка Testing Library сама не срабатывает —
 * вызываем `cleanup` явно.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// jsdom по умолчанию сообщает en-US; интерфейс рассчитан на ru-RU
Object.defineProperty(window.navigator, 'language', { value: 'ru-RU', configurable: true })
Object.defineProperty(window.navigator, 'languages', { value: ['ru-RU', 'ru'], configurable: true })

// findBy*/waitFor ждут по умолчанию 1 с — под нагрузкой полного прогона этого мало для цепочки запросов
configure({ asyncUtilTimeout: 4000 })

afterEach(() => {
  cleanup()
  // выбранная организация хранится в localStorage — между тестами её не переносим
  localStorage.clear()
  // тест с фейковыми таймерами не должен оставить их следующему
  vi.useRealTimers()
})
