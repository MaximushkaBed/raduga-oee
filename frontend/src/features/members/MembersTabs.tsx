/**
 * Вкладки экрана 17: «Организация», «Участники» и отключённые «Подключения» — по правилу «не выдавать
 * заглушку за работающую функцию» недоделанный раздел виден с пометкой «скоро» (AGENTS.md).
 */

/** `tab` — значение `?tab=`; всё, кроме `org`, — вкладка «Участники». */
export function MembersTabs({ tab, onOrg, onMembers }: { tab: string; onOrg: () => void; onMembers: () => void }) {
  return (
    <div className="tabs" role="tablist">
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'org'}
        className={tab === 'org' ? 'tab active' : 'tab'}
        onClick={onOrg}
      >
        Организация
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={tab !== 'org'}
        className={tab !== 'org' ? 'tab active' : 'tab'}
        onClick={onMembers}
      >
        Участники
      </button>
      <span className="tab disabled" title="Подключения ChatGPT/MCP появятся на следующем этапе" aria-disabled="true">
        Подключения <span className="soon">скоро</span>
      </span>
    </div>
  )
}
