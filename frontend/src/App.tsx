/**
 * Маршруты приложения; номера экранов — по `spec/docs/screens_and_copy.md`.
 * Без сессии доступны только `/login` и `/invite/:token`, остальное — под `RequireAuth`.
 * Меню строится по `/capabilities`, но доступ к данным всё равно решает сервер (ADR-0007).
 */
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import type { ReactNode } from 'react'
import { useSession } from './app/session'
import { startPath } from './app/landing'
import { LoginPage } from './features/LoginPage'
import { OverviewPage } from './features/OverviewPage'
import { SummaryPage } from './features/SummaryPage'
import { MembersPage } from './features/MembersPage'
import { InvitePage } from './features/InvitePage'
import { ScenarioNewPage } from './features/ScenarioNewPage'
import { ForecastPage } from './features/ForecastPage'
import { ForecastsPage } from './features/ForecastsPage'
import { ComparePage } from './features/ComparePage'
import { EventsIndex, EventsPage } from './features/EventsPage'
import { ShiftsPage } from './features/ShiftsPage'
import { SourcesPage } from './features/SourcesPage'
import { SourceDetailPage } from './features/SourceDetailPage'
import { RunPage, ScenariosPage } from './features/EmulatorPage'
import { EpisodePage } from './features/EpisodePage'
import { HelpPage } from './features/HelpPage'
import { HelpArticlePage } from './features/HelpArticlePage'
import { TourPage } from './features/TourPage'
import { AnalyticsPage } from './features/AnalyticsPage'
import { MachinePage } from './features/MachinePage'
import { MachinesPage } from './features/MachinesPage'
import { Shell } from './app/Shell'
import { Empty, Loading } from './features/common'

/** Без сессии — на вход; исходный адрес сохраняется в `state.from`, чтобы вернуться после входа. */
function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useSession()
  const loc = useLocation()
  if (loading) return <Loading />
  if (!me) return <Navigate to="/login" state={{ from: loc.pathname + loc.search }} replace />
  return <>{children}</>
}

/** Стартовый экран по роли (таблица ролей ТЗ, `app/landing.ts`); без ролей и организации — пустые состояния. */
function Landing() {
  const { caps, me } = useSession()
  if (!me?.organizations.length)
    return (
      <Shell crumbs={[]}>
        <Empty title="Нет организации" text="Ваша учётная запись ещё не добавлена ни в одну организацию." />
      </Shell>
    )
  const target = startPath(caps)
  if (target) return <Navigate to={target} replace />
  return (
    <Shell crumbs={[]}>
      <Empty title="Нет доступных разделов" text="Обратитесь к владельцу организации за назначением роли." />
    </Shell>
  )
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/settings" element={<Navigate to="/settings/members" replace />} />
      {/* один охранник на все разделы с сессией; страницы рендерятся в его Outlet */}
      <Route
        element={
          <RequireAuth>
            <Outlet />
          </RequireAuth>
        }
      >
        <Route path="/settings/members" element={<MembersPage />} />
        <Route path="/" element={<Landing />} />
        <Route path="/overview" element={<SummaryPage />} />
        <Route path="/shifts" element={<ShiftsPage />} />
        <Route path="/shifts/:shiftId" element={<OverviewPage />} />
        <Route path="/shifts/:shiftId/cycles" element={<EpisodePage />} />
        <Route path="/events" element={<EventsIndex />} />
        <Route path="/events/:eventId" element={<EventsPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/machines" element={<MachinesPage />} />
        <Route path="/machines/:machine" element={<MachinePage />} />
        <Route path="/scenarios" element={<ScenariosPage />} />
        <Route path="/scenarios/new" element={<ScenarioNewPage />} />
        <Route path="/scenarios/compare" element={<ComparePage />} />
        <Route path="/forecasts" element={<ForecastsPage />} />
        <Route path="/forecasts/:forecastId" element={<ForecastPage />} />
        <Route path="/scenarios/runs/:runId" element={<RunPage />} />
        <Route path="/sources" element={<SourcesPage />} />
        <Route path="/sources/:sourceSlug" element={<SourceDetailPage />} />
        <Route path="/help" element={<HelpPage />} />
        <Route path="/help/:slug" element={<HelpArticlePage />} />
        <Route path="/demo/sessions/:sessionId" element={<TourPage />} />
        <Route path="/demo/sessions/:sessionId/steps/:step" element={<TourPage />} />
        <Route
          path="*"
          element={
            <Shell crumbs={[]}>
              <Empty
                title="Страница не найдена"
                text={
                  <>
                    Проверьте адрес или <Link to="/">вернитесь к обзору</Link>.
                  </>
                }
              />
            </Shell>
          }
        />
      </Route>
    </Routes>
  )
}
