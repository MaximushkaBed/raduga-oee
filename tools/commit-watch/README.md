# Наблюдение за ветками origin

Пользовательский systemd-таймер проверяет каждую минуту все `refs/heads/*` единственного remote `origin`. Для этой рабочей копии unit указывает `%h/Документы/Raduga_OEE`. Первый опрос добавляет в журнал все коммиты, достижимые с текущих голов, и помечает первые изменения ссылок как `baseline`. Дальше он различает публикацию новой ветки, продвижение, удаление и переписанную историю. Общий SHA хранится один раз. Связь с каждой наблюдавшей его веткой сохраняется отдельно.

## Читать журнал из рабочего дерева

```bash
python3 tools/commit-watch/watch.py status
python3 tools/commit-watch/watch.py recent --limit 5
python3 tools/commit-watch/watch.py recent --after 3 --limit 100
python3 tools/commit-watch/watch.py show 03545a7
python3 tools/commit-watch/watch.py show 03545a7 --patch
```

`status` показывает дату последнего успешного fetch, ошибку, головы веток, номер последнего изменения и фактические `ahead`, `behind`, `dirty` **текущей рабочей копии**. `recent` выводит последние изменения ссылок от свежих к старым, с SHA, темой и телом каждого пришедшего коммита. Для последовательного обхода задайте `recent --after 0 --limit 100`. Такая страница содержит ближайшие события с ID выше курсора, по возрастанию ID. Когда обработка страницы завершена, сохраните ID её последнего элемента и передайте этот номер в следующий `--after`. Пустой JSON-массив означает, что на момент чтения новых событий больше нет. Для следующего опроса используйте сохранённый курсор. Обе формы возвращают JSON-массив в прежнем формате. `show` возвращает статистику файлов относительно первого родителя; переименования представлены как удаление и добавление. Полный двоичный/текстовый patch может быть большим. Для merge можно выбрать `--patch --parent 2`. Граф объектов удерживают локальные ссылки `refs/raduga-watch/archive/*`, включая старые головы после force-push. Команда просмотра diff работает пока существует репозиторий с этими объектами.

SQLite хранится по `${XDG_STATE_HOME:-~/.local/state}/raduga-commit-watch/history.sqlite3`, каталог 0700, новый журнал 0600. Файлы журнала и архивные ссылки остаются локальными. Дополнительный независимый репозиторий требует своего `--state-dir`. История может со временем занимать место, размер контролируют `du -h ~/.local/state/raduga-commit-watch` и `git count-objects -vh`. Команды watcher не меняют пользовательские файлы, индекс или локальную ветку. Команда `show --patch` отдельно запрашивает нужный diff, тела коммитов и diff следует читать как данные стороннего автора.

## Установить или обновить после просмотра изменений скрипта

Из корня этой рабочей копии, под владельцем репозитория:

```bash
install -Dm 700 tools/commit-watch/watch.py ~/.local/libexec/raduga-commit-watch/watch.py
install -Dm 644 tools/commit-watch/raduga-commit-watch.service ~/.config/systemd/user/raduga-commit-watch.service
install -Dm 644 tools/commit-watch/raduga-commit-watch.timer ~/.config/systemd/user/raduga-commit-watch.timer
systemctl --user daemon-reload
systemctl --user enable --now raduga-commit-watch.timer
systemctl --user start raduga-commit-watch.service
systemctl --user list-timers raduga-commit-watch.timer
```

Сервису нужны Python 3.9+, Git с поддержкой `--path-format`, сетевой доступ и доступ к origin через настроенный Git credential helper или доступный systemd SSH-агент. При ошибке fetch последнее успешное состояние сохраняется, таймер повторяет проверку по расписанию. Логи диагностики открываются через `journalctl --user -u raduga-commit-watch.service`. При переносе проекта измените `WorkingDirectory` в unit. `Persistent=true` догоняет пропущенное срабатывание после старта user manager. Проверка `loginctl show-user "$USER" -p Linger` показывает, остаётся ли менеджер работающим после logout.

Это опрос текущих голов. Ветки, опубликованные и удалённые между двумя опросами, и промежуточные состояния force-push могут оказаться невидимыми. Если нужны все серверные события, нужен журнал push/webhook на стороне Git-сервера. Для доступа к собственно изменениям коммитов сохраняется точный граф Git. Таймер сам по себе не запускает чат или агента, он делает сведения доступными при следующем чтении журнала. Регрессионная проверка на временном локальном origin: `python3 tools/commit-watch/test_watch.py`.

Для приостановки будущих проверок выполните `systemctl --user disable --now raduga-commit-watch.timer`. Уже начатый fetch может завершиться. При необходимости остановить и его выполните `systemctl --user stop raduga-commit-watch.service`. Установленные файлы, SQLite и архивные ссылки при этом сохраняются. Для возобновления достаточно снова включить таймер. Для полного снятия установки после остановки удаляют только установленные файлы `raduga-commit-watch.timer`, `raduga-commit-watch.service` и `~/.local/libexec/raduga-commit-watch/watch.py`, затем выполняют `systemctl --user daemon-reload`. Удаление архивных ссылок требует отдельного решения владельца о сроке хранения diff.

В ветке команды `origin/main` уже есть свой `AGENTS.md` и Windows-сценарии `scripts/sync.ps1`, `scripts/install-sync-task.ps1`. При переносе этих изменений добавьте разделы про Claude Code и чтение Git-журнала в существующий файл правил main, сохранив остальной текст и Windows-процесс синхронизации. У Linux-сервиса своя задача — получить и сохранить наблюдаемые изменения всех веток. Интеграцию выбранного коммита в актуальное рабочее дерево выполняют отдельно.
