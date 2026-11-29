# Правила для агентов (Codex, Claude Code)

- ТЗ — `spec/SPEC.md` и `spec/docs/*`. Порядок работ — `spec/docs/roadmap.md`. Приёмка — `spec/docs/acceptance.md`.
- Производственные числа считает только backend (`backend/app/metrics.py`). Модель интерпретирует свидетельства, но не считает и не подменяет числа.
- Неизвестное — `null` с причиной, а не 0. NO_SIGNAL означает «неизвестно», а не простой.
- Права проверяются на сервере через `OrgContext.can(...)` для конкретного станка. Чужая организация и объект вне области дают одинаковый 404.
- Новые эндпоинты вызывают функции из `services.py` и не дублируют расчёты.
- Не выдавать заглушку за работающую функцию: недоделанный раздел отключён в меню с пометкой «скоро».
- Секреты только в `.env`, его не коммитить. Демо-пароль — `DEMO_PASSWORD`.
- После изменений запускать `cd backend && .venv/Scripts/python -m pytest -q` и `cd frontend && npm test && npm run build`; перед сдачей — ещё `npm run test:e2e` (Playwright на отдельной копии базы, демо-базу не трогает).
- Фронтенд: страница `features/XxxPage.tsx` — загрузка и раскладка; её части и чистая логика — в `features/<экран>/`; HTTP только через `shared/api.ts`, живые обновления только через `shared/usePolling.ts` (ADR-0014); цвета — переменные из `styles/tokens.css`.
- Схема БД меняется только миграцией Alembic: `alembic revision --autogenerate -m "..."`.
- Стиль кода: Python — `cd backend && .venv/Scripts/ruff format app tests && .venv/Scripts/ruff check app tests`; фронтенд — `cd frontend && npm run format && npm run lint`.
- Комментарии — на русском и объясняют «почему», а не пересказывают код: у модуля — docstring о назначении и границах, у публичной функции — что делает и какие правила предметной области соблюдает, внутри — только неочевидные решения (ссылка на ADR или пункт ТЗ, если есть).
- Синхронизация с GitHub: `pwsh -File scripts/sync.ps1` (только fast-forward, локальные правки не трогает); регулярно — `pwsh -File scripts/install-sync-task.ps1`.
