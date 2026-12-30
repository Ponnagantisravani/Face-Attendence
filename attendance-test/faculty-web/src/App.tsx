import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  clearStoredToken,
  getMe,
  getSessionDashboard,
  getStoredToken,
  listSessions,
} from './api/client';
import { LoginPage } from './components/LoginPage';
import { PastSessionsView } from './components/PastSessionsView';
import { SessionRosterView } from './components/SessionRosterView';
import { EnrollmentWindowView } from './components/EnrollmentWindowView';
import {
  PortalUser,
  SessionDashboardResponse,
  SessionSummaryItem,
  userHasRole,
} from './types/attendance';

// Strictly lazy-loaded ONLY in development mode — completely tree-shaken from production builds!
const LazyDemoCoordinator = import.meta.env.DEV
  ? React.lazy(() =>
      import('./components/DemoCoordinatorPage').then(m => ({ default: m.DemoCoordinatorPage }))
    )
  : null;

const LazyDemoStudent = import.meta.env.DEV
  ? React.lazy(() =>
      import('./components/DemoStudentPage').then(m => ({ default: m.DemoStudentPage }))
    )
  : null;

type NavTab = 'live' | 'past' | 'enrollment';

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'FN';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function FacultyPortalApp() {
  const [user, setUser] = useState<PortalUser | null>(null);
  const [booting, setBooting] = useState(true);
  const [tab, setTab] = useState<NavTab>('live');

  const [sessions, setSessions] = useState<SessionSummaryItem[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);

  const [sectionFilter, setSectionFilter] = useState('');
  const [selectedPastId, setSelectedPastId] = useState<string | null>(null);

  const [dashboard, setDashboard] = useState<SessionDashboardResponse | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    let active = true;
    async function restore() {
      const token = getStoredToken();
      if (!token) {
        if (active) setBooting(false);
        return;
      }
      try {
        const res = await getMe();
        if (userHasRole(res.user, 'faculty') && active) {
          setUser(res.user);
        } else {
          clearStoredToken();
        }
      } catch {
        clearStoredToken();
      } finally {
        if (active) setBooting(false);
      }
    }
    restore();
    return () => {
      active = false;
    };
  }, []);

  const fetchSessions = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setLoadingSessions(true);
      setSessionsError(null);
      try {
        const res = await listSessions({
          section: sectionFilter || undefined,
          limit: 50,
        });
        setSessions(res.sessions);
      } catch (err) {
        setSessionsError(
          err instanceof ApiError ? err.message : 'Unable to load sessions from the server.'
        );
      } finally {
        if (showSpinner) setLoadingSessions(false);
      }
    },
    [sectionFilter]
  );

  useEffect(() => {
    if (!user) return;
    fetchSessions(true);
    const poller = setInterval(() => fetchSessions(false), 3000);
    return () => clearInterval(poller);
  }, [user, fetchSessions]);

  const activeSession = useMemo(
    () => sessions.find(s => s.codeActive) || null,
    [sessions]
  );

  const pastSessions = useMemo(
    () => sessions.filter(s => !s.codeActive),
    [sessions]
  );

  const targetSessionId =
    tab === 'live' ? activeSession?.id || null : selectedPastId;

  const fetchDashboard = useCallback(async (sessionId: string, showSpinner = false) => {
    if (showSpinner) setDashboardLoading(true);
    try {
      const data = await getSessionDashboard(sessionId);
      setDashboard(data);
    } catch (err) {
      setSessionsError(
        err instanceof ApiError ? err.message : 'Unable to load session details.'
      );
    } finally {
      if (showSpinner) setDashboardLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user || !targetSessionId) {
      setDashboard(null);
      return;
    }

    fetchDashboard(targetSessionId, true);
    if (tab !== 'live') return;

    const poller = setInterval(() => fetchDashboard(targetSessionId, false), 3000);
    return () => clearInterval(poller);
  }, [user, targetSessionId, tab, fetchDashboard]);

  useEffect(() => {
    if (!activeSession) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activeSession]);

  const handleLogout = () => {
    clearStoredToken();
    setUser(null);
    setSessions([]);
    setDashboard(null);
    setSelectedPastId(null);
  };

  if (booting) {
    return (
      <div className="login-shell">
        <main className="login-main">
          <div className="state-card">
            <h2 className="state-title">Loading Faculty Portal...</h2>
          </div>
        </main>
      </div>
    );
  }

  if (!user) {
    return <LoginPage onLoggedIn={u => setUser(u)} />;
  }

  const remainingMs = activeSession
    ? Math.max(0, new Date(activeSession.codeExpiresAt).getTime() - nowMs)
    : 0;

  return (
    <div>
      <header className="top-header">
        <div className="header-inner">
          <div className="header-bar">
            <div className="brand">
              <img src="/gvpcew-logo.png" alt="GVPCEW logo" className="brand-logo" />
              <div>
                <div className="brand-title">Attendance</div>
                <div className="brand-subtitle">GVPCEW Faculty Portal</div>
              </div>
            </div>

            <nav className="desktop-nav" aria-label="Main navigation">
              <button
                type="button"
                className={`desktop-nav-btn ${tab === 'live' ? 'active' : ''}`}
                onClick={() => {
                  setTab('live');
                  setSelectedPastId(null);
                }}
              >
                Live
              </button>
              <button
                type="button"
                className={`desktop-nav-btn ${tab === 'past' ? 'active' : ''}`}
                onClick={() => setTab('past')}
              >
                Past
              </button>
              <button
                type="button"
                className={`desktop-nav-btn ${tab === 'enrollment' ? 'active' : ''}`}
                onClick={() => setTab('enrollment')}
              >
                Enrollment
              </button>
            </nav>

            <div className="header-actions">
              <span className="avatar-circle" title={user.fullName}>
                {getInitials(user.fullName)}
              </span>
              <button type="button" className="logout-btn" onClick={handleLogout}>
                Sign out
              </button>
            </div>
          </div>

          <div className="hero-row">
            <div>
              <h1 className="hero-title">
                {tab === 'live'
                  ? 'Live session'
                  : tab === 'enrollment'
                  ? 'Enrollment & Accounts'
                  : selectedPastId && dashboard
                  ? `Section ${dashboard.session.section} • ${dashboard.session.subjectCode}`
                  : 'Past sessions'}
              </h1>
              <div className="hero-meta">
                {tab === 'live' ? (
                  activeSession ? (
                    <>
                      <span className="session-pill">
                        <span className="session-dot" />
                        Session open
                      </span>
                      <span className="hero-subject">
                        Section {activeSession.section} • {activeSession.subjectCode} •{' '}
                        {activeSession.sessionLabel ||
                          (activeSession.sessionType === 'LAB' ? 'Lab' : 'Theory')}
                      </span>
                    </>
                  ) : (
                    <span className="session-pill closed">
                      <span className="session-dot" />
                      No live session
                    </span>
                  )
                ) : tab === 'enrollment' ? (
                  <span className="hero-subject">
                    Open 15-minute enrollment windows and manage student resets
                  </span>
                ) : (
                  <span className="hero-subject">Real records from completed sessions</span>
                )}
              </div>
            </div>

            {tab === 'live' && activeSession ? (
              <div className="hero-timer">
                Time left <strong>{formatCountdown(remainingMs)}</strong>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <main className="page-main">
        {sessionsError ? (
          <div className="error-banner" role="alert">
            {sessionsError}
          </div>
        ) : null}

        {tab === 'live' ? (
          loadingSessions && !activeSession ? (
            <div className="state-card">
              <h2 className="state-title">Checking for live sessions...</h2>
            </div>
          ) : activeSession && dashboard ? (
            <SessionRosterView
              dashboard={dashboard}
              showSectionDropdown={true}
              sectionFilter={sectionFilter}
              onSectionFilterChange={setSectionFilter}
              onRefreshDashboard={() => fetchDashboard(activeSession.id, false)}
            />
          ) : (
            <>
              <section className="card">
                <div
                  className="controls-row"
                  style={{ gridTemplateColumns: 'minmax(160px, 220px)' }}
                >
                  <select
                    className="control-select"
                    aria-label="Filter by section"
                    value={sectionFilter}
                    onChange={e => setSectionFilter(e.target.value)}
                  >
                    <option value="">All sections</option>
                    <option value="1">Section 1</option>
                    <option value="2">Section 2</option>
                    <option value="3">Section 3</option>
                    <option value="4">Section 4</option>
                    {import.meta.env.DEV ? (
                      <option value="DEMO">Demo Section (Dev)</option>
                    ) : null}
                  </select>
                </div>
              </section>
              <div className="state-card">
                <h2 className="state-title">No live attendance session right now</h2>
                <p className="state-text">
                  When a student coordinator starts a 2-minute check-in session, live student
                  statuses will appear here automatically every few seconds.
                </p>
              </div>
            </>
          )
        ) : tab === 'enrollment' ? (
          <EnrollmentWindowView />
        ) : (
          <PastSessionsView
            sessions={pastSessions}
            loading={loadingSessions}
            error={null}
            sectionFilter={sectionFilter}
            onSectionFilterChange={setSectionFilter}
            selectedSessionId={selectedPastId}
            onSelectSession={setSelectedPastId}
            dashboard={dashboard}
            dashboardLoading={dashboardLoading}
            onRefreshDashboard={() => {
              if (selectedPastId) fetchDashboard(selectedPastId, false);
            }}
          />
        )}
      </main>

      <nav className="bottom-nav" aria-label="Mobile navigation">
        <button
          type="button"
          className={`bottom-nav-btn ${tab === 'live' ? 'active' : ''}`}
          onClick={() => {
            setTab('live');
            setSelectedPastId(null);
          }}
        >
          Live
        </button>
        <button
          type="button"
          className={`bottom-nav-btn ${tab === 'past' ? 'active' : ''}`}
          onClick={() => setTab('past')}
        >
          Past
        </button>
        <button
          type="button"
          className={`bottom-nav-btn ${tab === 'enrollment' ? 'active' : ''}`}
          onClick={() => setTab('enrollment')}
        >
          Enrollment
        </button>
      </nav>
    </div>
  );
}

export default function App() {
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';

  if (import.meta.env.DEV && LazyDemoCoordinator && pathname.startsWith('/demo/coordinator')) {
    return (
      <Suspense fallback={<div className="phone-sim-page"><div className="state-card">Loading /demo/coordinator...</div></div>}>
        <LazyDemoCoordinator />
      </Suspense>
    );
  }

  if (import.meta.env.DEV && LazyDemoStudent && pathname.startsWith('/demo/student')) {
    return (
      <Suspense fallback={<div className="phone-sim-page"><div className="state-card">Loading /demo/student...</div></div>}>
        <LazyDemoStudent />
      </Suspense>
    );
  }

  // In production, /demo/* is impossible to access — redirect cleanly to Faculty root
  if (!import.meta.env.DEV && pathname.startsWith('/demo')) {
    if (typeof window !== 'undefined') {
      window.history.replaceState({}, '', '/');
    }
  }

  return <FacultyPortalApp />;
}
