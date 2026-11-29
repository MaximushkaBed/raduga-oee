/**
 * Рендер всего приложения (`App` со всеми маршрутами) на заданном адресе. Отдельно от `test-utils`,
 * чтобы тесты одного компонента не тянули за собой импорт всех страниц.
 */
import App from '../App'
import { renderWithApp, type RenderAppOptions } from './test-utils'

export function renderApp(route: RenderAppOptions['route'], opts: Omit<RenderAppOptions, 'route' | 'path'> = {}) {
  return renderWithApp(<App />, { ...opts, route })
}
