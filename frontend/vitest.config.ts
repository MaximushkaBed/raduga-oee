/**
 * Конфигурация автотестов фронтенда (Vitest + Testing Library + jsdom).
 *
 * Берёт плагины из `vite.config.ts`, чтобы тесты собирались так же, как приложение.
 * Пояс и язык фиксированы: интерфейс обязан показывать время завода (Asia/Almaty) и русские подписи
 * независимо от машины, на которой запущены тесты (ADR-0012). Пояс задаётся до запуска воркеров,
 * они наследуют окружение.
 */
import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config'

process.env.TZ = 'Asia/Almaty'
process.env.LANG = 'ru_RU.UTF-8'

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      env: { TZ: 'Asia/Almaty', LANG: 'ru_RU.UTF-8' },
      // моки fetch/глобалов не протекают между тестами
      restoreMocks: true,
      // Страницы рендерятся целиком в jsdom, а user.type печатает посимвольно: при полном параллельном
      // прогоне (850 тестов) отдельный тест формы занимает 3–5 с. Запас по времени убирает ложные падения.
      testTimeout: 15_000,
      unstubGlobals: true,
      coverage: {
        provider: 'v8',
        include: ['src/**/*.{ts,tsx}'],
        exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/main.tsx', 'src/vite-env.d.ts', 'src/shared/types.ts'],
        reporter: ['text', 'html'],
      },
    },
  }),
)
