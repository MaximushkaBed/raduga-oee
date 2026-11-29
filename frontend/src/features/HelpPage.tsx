import { Link } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'

const guides = [
  { permission: 'production.read', title: 'Как проверить OEE смены?', text: 'Откройте смену и нажмите OEE. В формуле указаны плановое время, время работы, норматив цикла, число гнёзд и выпуск. Интервал без связи отмечен на вкладке «Ход смены».', to: '/shifts', link: 'Выбрать смену' },
  { permission: 'production.read', title: 'Как разобраться с остановкой?', text: 'В очереди выберите остановку. Сопоставьте время сообщения станка с записью мастера. Решение и историю изменений можно посмотреть в карточке события.', to: '/events', link: 'Открыть события' },
  { permission: 'sources.import', title: 'Как загрузить смены из CSV?', text: 'В источниках выберите учебный набор и файлы из одного каталога. Проверьте результат предварительной загрузки и подтвердите импорт.', to: '/sources', link: 'Открыть источники' },
  { permission: 'scenarios.read', title: 'Где посмотреть прогноз?', text: 'Откройте прогон и продвиньте виртуальные часы до конца смены. Для первого прогноза нужны три завершённые смены с полными данными. После следующей смены можно сравнить рассчитанный выпуск с фактом.', to: '/scenarios', link: 'Открыть сценарии' },
  { permission: 'org.members.read', title: 'Где проверить доступ участника?', text: 'В настройках выберите участника. В карточке показаны его роли и область доступа. Возможность менять назначения зависит от ваших прав.', to: '/settings/members', link: 'Открыть участников' },
]
export function HelpPage() {
  const { caps } = useSession()
  return <Shell crumbs={['Помощь']}><div className="page-head"><h1>Помощь</h1></div>
    <section className="help-guides"><h2>Работа с производством</h2>
      {guides.filter(g => caps?.permissions[g.permission]?.any).map(g =>
        <details key={g.to}><summary>{g.title}</summary><p>{g.text}</p><Link to={g.to}>{g.link} ↗</Link></details>)}
    </section></Shell>
}
