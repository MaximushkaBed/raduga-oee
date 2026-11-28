import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icons";
import { ShiftRef, User, time } from "./types";
export const titles = {
  overview: "Обзор",
  shifts: "Смены",
  events: "События",
  forecast: "Прогноз",
  scenarios: "Сценарии",
  sources: "Источники",
  settings: "Настройки",
  help: "Помощь",
};
export type Section = keyof typeof titles;
export function Workspace({
  section,
  view,
  user,
  rows,
  logout,
  children,
}: {
  section: Section;
  view: string;
  user: User;
  rows: ShiftRef[];
  logout: () => void;
  children: ReactNode;
}) {
  const [mobile, setMobile] = useState(false),
    [popup, setPopup] = useState(""),
    [query, setQuery] = useState("");
  const dialog = useRef<HTMLDialogElement>(null),
    toggle = useRef<HTMLButtonElement>(null),
    sidebar = useRef<HTMLElement>(null),
    body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setPopup("");
    setMobile(false);
  }, [view]);
  useEffect(() => {
    if (popup && !dialog.current?.open) dialog.current?.showModal();
    if (!popup && dialog.current?.open) dialog.current.close();
  }, [popup]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuery("");
        setPopup("search");
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (!mobile || !body.current) return;
    const content = body.current;
    content.inert = true;
    sidebar.current?.querySelector<HTMLElement>("a")?.focus();
    const breakpoint = matchMedia("(min-width: 761px)");
    const close = () => setMobile(false);
    const handleKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") close();
      if (e.key !== "Tab") return;
      const links =
        sidebar.current?.querySelectorAll<HTMLElement>("button, a[href]");
      if (!links?.length) return;
      const first = links[0],
        last = links[links.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKey);
    breakpoint.addEventListener("change", close);
    return () => {
      content.inert = false;
      document.removeEventListener("keydown", handleKey);
      breakpoint.removeEventListener("change", close);
      if (!breakpoint.matches) toggle.current?.focus();
    };
  }, [mobile]);
  const nav = (keys: Section[]) =>
    keys.map((k) => (
      <a
        key={k}
        href={"#" + k}
        className={section === k ? "active" : ""}
        aria-current={section === k ? "page" : undefined}
        onClick={() => setMobile(false)}
      >
        <Icon name={k} />
        {titles[k]}
      </a>
    ));
  const pending = rows.flatMap((s) =>
    s.stops
      .filter((e) => !e.category)
      .map((e) => ({
        label: s.code + " · " + time(e.start) + "–" + time(e.end),
        href: "#shift/" + s.id + "/" + e.record_id,
      })),
  );
  const results = [
    ...rows.map((s) => ({
      label: s.code + " · " + s.machine + " · " + s.product,
      href: "#shift/" + s.id,
    })),
    ...rows.flatMap((s) =>
      s.stops.map((e) => ({
        label: e.record_id + " · " + time(e.start) + " · " + s.machine,
        href: "#shift/" + s.id + "/" + e.record_id,
      })),
    ),
    ...Object.entries(titles).map(([k, n]) => ({ label: n, href: "#" + k })),
  ].filter((r) => r.label.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className={"shell" + (mobile ? " menu-open" : "")}>
      <aside id="work-menu" ref={sidebar}>
        <a className="brand" href="#overview" onClick={() => setMobile(false)}>
          <Icon name="pulse" size={27} />
          Радуга
        </a>
        <button className="workspace-name" onClick={() => setPopup("area")}>
          Производство <span>⌄</span>
        </button>
        <nav aria-label="Производство">
          {nav(["overview", "shifts", "events", "forecast", "scenarios"])}
        </nav>
        <nav className="lower-nav" aria-label="Служебные разделы">
          {nav(["sources", "settings", "help"])}
        </nav>
      </aside>
      {mobile && (
        <button
          className="nav-scrim"
          aria-label="Закрыть меню"
          onClick={() => setMobile(false)}
        />
      )}
      <div className="work-body" ref={body}>
        <header className="toolbar">
          <button
            className="mobile-toggle"
            ref={toggle}
            aria-label="Меню"
            aria-controls="work-menu"
            aria-expanded={mobile}
            onClick={() => setMobile(!mobile)}
          >
            <Icon name="menu" />
          </button>
          <div className="crumb">
            <a href="#overview">Радуга</a>
            <em>/</em>
            {section === "overview" ? "Пластмассы" : titles[section]}
          </div>
          <button
            className="search-trigger"
            onClick={() => {
              setQuery("");
              setPopup("search");
            }}
            aria-label="Поиск по производству"
          >
            <Icon name="search" size={17} />
            <span>Поиск по производству</span>
            <kbd>⌘K</kbd>
          </button>
          <button
            className={"bell" + (pending.length ? " unread" : "")}
            aria-label="Уведомления"
            onClick={() => setPopup("alerts")}
          >
            <Icon name="events" />
          </button>
          <button
            className="avatar"
            aria-label="Профиль и выход"
            onClick={() => setPopup("profile")}
          >
            {user.display_name
              .split(" ")
              .map((n) => n[0])
              .slice(0, 2)
              .join("")}
          </button>
        </header>
        <main>{children}</main>
      </div>
      <dialog
        className="utility-dialog"
        aria-labelledby="utility-heading"
        ref={dialog}
        onClose={() => setPopup("")}
        onClick={(e) => {
          if (e.target === dialog.current) setPopup("");
        }}
      >
        <div>
          <div className="dialog-head">
            <h2 id="utility-heading">
              {
                {
                  search: "Поиск по производству",
                  area: "Производство",
                  alerts: "Уведомления",
                  profile: "Профиль",
                }[popup]
              }
            </h2>
            <button aria-label="Закрыть окно" onClick={() => setPopup("")}>
              ×
            </button>
          </div>
          {popup === "search" && (
            <>
              <input
                aria-label="Поисковый запрос"
                autoFocus
                value={query}
                placeholder="Смена, станок, событие или раздел"
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="results">
                {results.map((r) => (
                  <a href={r.href} key={r.href} onClick={() => setPopup("")}>
                    {r.label} <span>↗</span>
                  </a>
                ))}
                {!results.length && <p>Совпадений нет</p>}
              </div>
            </>
          )}
          {popup === "alerts" && (
            <div className="results">
              {rows
                .filter((r) => !r.metrics.complete)
                .map((s) => (
                  <a
                    key={s.id}
                    href={"#shift/" + s.id}
                    onClick={() => setPopup("")}
                  >
                    {s.code} · неполные данные ↗
                  </a>
                ))}
              {pending.length ? (
                <h3>Остановки на проверке · {pending.length}</h3>
              ) : (
                <p>Все остановки разобраны</p>
              )}
              {pending.map((r) => (
                <a key={r.href} href={r.href} onClick={() => setPopup("")}>
                  {r.label} ↗
                </a>
              ))}
            </div>
          )}
          {popup === "profile" && (
            <>
              <h3>{user.display_name}</h3>
              <p>Радуга KDR · Мастер участка</p>
              <button
                onClick={() => {
                  setPopup("");
                  logout();
                }}
              >
                Выйти
              </button>
            </>
          )}
          {popup === "area" && (
            <>
              <p>Радуга KDR · Пластмассы</p>
              <p>{user.machines.join(" · ")}</p>
              <a href="#machines" onClick={() => setPopup("")}>
                Открыть обзор по станкам ↗
              </a>
            </>
          )}
        </div>
      </dialog>
    </div>
  );
}
