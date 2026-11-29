/**
 * Маршруты приложения. Номера экранов — по `spec/docs/screens_and_copy.md`:
 * `/overview` — 16 сводка руководителя, `/shifts/:id` — 01 обзор смены, `/shifts/:id/cycles` — 04 замедление,
 * `/events/:id` — 03 разбор остановки, `/scenarios/new` — 05, `/scenarios/runs/:id` — эмулятор / 06 симуляция,
 * `/forecasts/:id` — 07 прогноз, `/scenarios/compare` — 11 «что, если», `/settings/members` — 17 участники.
 *
 * Все разделы, кроме входа и приглашения, требуют сессии. Видимость разделов в меню — по `/capabilities`,
 * но доступ к данным всё равно решает сервер (ADR-0007).
 */
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import type { ReactNode } from 'react'
import { useSession } from './app/session'
import { LoginPage } from './features/LoginPage'
import { OverviewPage } from './features/OverviewPage'
import { SummaryPage } from './features/SummaryPage'
import { MembersPage } from './features/MembersPage'
import { InvitePage } from './features/InvitePage'
import { ScenarioNewPage } from './features/ScenarioNewPage'
import { ForecastPage, ForecastsPage } from './features/ForecastPage'
import { ComparePage } from './features/ComparePage'
import { EventsIndex, EventsPage } from './features/EventsPage'
import { ShiftsPage } from './features/ShiftsPage'
import { SourcesPage } from './features/SourcesPage'
import { RunPage, ScenariosPage } from './features/EmulatorPage'
import { EpisodePage } from './features/EpisodePage'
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

/**
 * Начальный экран по разрешениям (первое подходящее): подтверждающий причины (мастер) — очередь
 * остановок на проверке; читающий производство — сводка; администратор доступа — участники;
 * технический администратор — источники.
 */
function Landing() {
  const { caps, me } = useSession()
  if (!me?.organizations.length)
    return (
      <Shell crumbs={[]}>
        <Empty title="Нет организации" text="Ваша учётная запись ещё не добавлена ни в одну организацию." />
      </Shell>
    )
  if (caps?.permissions['decisions.confirm']?.any) return <Navigate to="/events?status=pending" replace />
  if (caps?.permissions['production.read']?.any) return <Navigate to="/overview" replace />
  if (caps?.permissions['org.members.read']?.any) return <Navigate to="/settings/members" replace />
  if (caps?.permissions['sources.metadata.read']?.any) return <Navigate to="/sources" replace />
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
      <Route
        path="/settings/members"
        element={
          <RequireAuth>
            <MembersPage />
          </RequireAuth>
        }
      />
      <Route
        path="/"
        element={
          <RequireAuth>
            <Landing />
          </RequireAuth>
        }
      />
      <Route
        path="/overview"
        element={
          <RequireAuth>
            <SummaryPage />
          </RequireAuth>
        }
      />
      <Route
        path="/shifts"
        element={
          <RequireAuth>
            <ShiftsPage />
          </RequireAuth>
        }
      />
      <Route
        path="/shifts/:shiftId"
        element={
          <RequireAuth>
            <OverviewPage />
          </RequireAuth>
        }
      />
      <Route
        path="/shifts/:shiftId/cycles"
        element={
          <RequireAuth>
            <EpisodePage />
          </RequireAuth>
        }
      />
      <Route
        path="/events"
        element={
          <RequireAuth>
            <EventsIndex />
          </RequireAuth>
        }
      />
      <Route
        path="/events/:eventId"
        element={
          <RequireAuth>
            <EventsPage />
          </RequireAuth>
        }
      />
      <Route
        path="/scenarios"
        element={
          <RequireAuth>
            <ScenariosPage />
          </RequireAuth>
        }
      />
      <Route
        path="/scenarios/new"
        element={
          <RequireAuth>
            <ScenarioNewPage />
          </RequireAuth>
        }
      />
      <Route
        path="/scenarios/compare"
        element={
          <RequireAuth>
            <ComparePage />
          </RequireAuth>
        }
      />
      <Route
        path="/forecasts"
        element={
          <RequireAuth>
            <ForecastsPage />
          </RequireAuth>
        }
      />
      <Route
        path="/forecasts/:forecastId"
        element={
          <RequireAuth>
            <ForecastPage />
          </RequireAuth>
        }
      />
      <Route
        path="/scenarios/runs/:runId"
        element={
          <RequireAuth>
            <RunPage />
          </RequireAuth>
        }
      />
      <Route
        path="/sources"
        element={
          <RequireAuth>
            <SourcesPage />
          </RequireAuth>
        }
      />
      <Route
        path="*"
        element={
          <RequireAuth>
            <Shell crumbs={[]}>
              <Empty title="Страница не найдена" text="Проверьте адрес или вернитесь к обзору." />
            </Shell>
          </RequireAuth>
        }
      />
    </Routes>
  )
}
