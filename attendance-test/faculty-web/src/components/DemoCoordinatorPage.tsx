import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  clearStoredToken,
  closeSession,
  getMe,
  getSessionDashboard,
  getStoredToken,
  getSubjects,
  loginWithRollNumber,
  setStoredToken,
  startSession,
} from '../api/client';
import {
  DisplayStatus,
  PortalUser,
  RoomCodeSlot,
  RosterEntry,
  SessionSummaryItem,
  SubjectItem,
} from '../types/attendance';

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function statusClass(status: DisplayStatus): string {
  switch (status) {
    case 'Present':
      return 'status-badge status-present';
    case 'Camera not opened':
      return 'status-badge status-camera';
    case 'Face mismatch':
    case 'Absent':
      return 'status-badge status-mismatch';
    default:
      return 'status-badge status-not-connected';
  }
}

export const DemoCoordinatorPage: React.FC = () => {
  const [user, setUser] = useState<PortalUser | null>(null);
  const [booting, setBooting] = useState(true);

  const [rollNumber, setRollNumber] = useState('DEMO-COORD');
  const [pin, setPin] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [subjects, setSubjects] = useState<SubjectItem[]>([]);
  const [loadingSubjects, setLoadingSubjects] = useState(false);
  const [selectedSubjectId, setSelectedSubjectId] = useState('');
  const [isLab, setIsLab] = useState(false);

  const [activeSession, setActiveSession] = useState<SessionSummaryItem | null>(null);
  const [roster, setRoster] = useState<RosterEntry[]>([]);
  const [counts, setCounts] = useState({
    total: 0,
    present: 0,
    absent: 0,
    cameraNotOpened: 0,
    faceMismatch: 0,
    notConnected: 0,
  });

  const [nowMs, setNowMs] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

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
        if (active && res.user.role === 'coordinator' && res.user.section === 'DEMO') {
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

  useEffect(() => {
    if (!user) return;
    let active = true;
    async function loadSubjects() {
      setLoadingSubjects(true);
      try {
        const res = await getSubjects();
        if (!active) return;
        setSubjects(res.subjects);
        if (res.subjects.length > 0) {
          setSelectedSubjectId(res.subjects[0].id);
          setIsLab(res.subjects[0].is_lab);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof ApiError ? err.message : 'Could not load subjects.');
        }
      } finally {
        if (active) setLoadingSubjects(false);
      }
    }
    loadSubjects();
    return () => {
      active = false;
    };
  }, [user]);

  const currentSlotInfo = useMemo<{
    slot: RoomCodeSlot | null;
    slotNumber: number;
    totalSlots: number;
    nextRotationSec: number;
  }>(() => {
    const schedule = activeSession?.roomCodeSchedule || [];
    if (!activeSession || schedule.length === 0) {
      return { slot: null, slotNumber: 1, totalSlots: 1, nextRotationSec: 0 };
    }
    const found =
      schedule.find(item => {
        const from = new Date(item.validFrom).getTime();
        const until = new Date(item.validUntil).getTime();
        return nowMs >= from && nowMs < until;
      }) || schedule[schedule.length - 1];

    const untilMs = new Date(found.validUntil).getTime();
    return {
      slot: found,
      slotNumber: found.slot + 1,
      totalSlots: schedule.length,
      nextRotationSec: Math.max(0, Math.ceil((untilMs - nowMs) / 1000)),
    };
  }, [activeSession, nowMs]);

  useEffect(() => {
    if (!activeSession || activeSession.status !== 'ACTIVE') return;
    const timer = setInterval(() => {
      const tick = Date.now();
      setNowMs(tick);
      if (tick >= new Date(activeSession.codeExpiresAt).getTime()) {
        setActiveSession(prev => (prev ? { ...prev, status: 'CLOSED' } : null));
        setInfo('2-minute check-in window ended. Session closed automatically.');
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeSession]);

  const fetchLiveCounts = useCallback(async (sessionId: string) => {
    try {
      const dash = await getSessionDashboard(sessionId);
      setCounts({
        total: dash.summary.totalEnrolled,
        present: dash.summary.presentCount,
        absent: dash.summary.absentCount,
        cameraNotOpened: dash.summary.cameraNotOpenedCount,
        faceMismatch: dash.summary.faceMismatchCount,
        notConnected: dash.summary.notConnectedCount,
      });
      setRoster(dash.roster || []);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    if (!activeSession) return;
    fetchLiveCounts(activeSession.id);
    if (activeSession.status !== 'ACTIVE') return;
    const poller = setInterval(() => fetchLiveCounts(activeSession.id), 3000);
    return () => clearInterval(poller);
  }, [activeSession, fetchLiveCounts]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginBusy(true);
    try {
      const res = await loginWithRollNumber({
        rollNumber,
        pin: pin.trim() || undefined,
        expectedRole: 'coordinator',
      });
      if (res.user.section !== 'DEMO') {
        throw new ApiError('Use DEMO-COORD on this demo page so real student accounts stay untouched.', 403, 'DEMO_ONLY');
      }
      setStoredToken(res.token, res.deviceId);
      setUser(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PIN_REQUIRED') {
        setLoginError('First login: enter the demo PIN (123456).');
      } else {
        setLoginError(err instanceof ApiError ? err.message : 'Sign in failed.');
      }
    } finally {
      setLoginBusy(false);
    }
  };

  const handleStart = async () => {
    if (!selectedSubjectId) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const { session } = await startSession({
        subjectId: selectedSubjectId,
        section: 'DEMO',
        isLab,
      });
      setNowMs(Date.now());
      setActiveSession(session);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start session.');
    } finally {
      setBusy(false);
    }
  };

  const handleEndEarly = async () => {
    if (!activeSession) return;
    setBusy(true);
    setError(null);
    try {
      const { session } = await closeSession(activeSession.id);
      setActiveSession(prev => (prev ? { ...prev, status: session.status } : null));
      setInfo('Session ended early.');
      fetchLiveCounts(activeSession.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not end session.');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = () => {
    clearStoredToken();
    setUser(null);
    setActiveSession(null);
    setRoster([]);
  };

  if (booting) {
    return (
      <div className="phone-sim-page">
        <div className="state-card">Loading Demo Coordinator...</div>
      </div>
    );
  }

  const remainingMs = activeSession
    ? Math.max(0, new Date(activeSession.codeExpiresAt).getTime() - nowMs)
    : 0;
  const isOpen = activeSession?.status === 'ACTIVE';

  return (
    <div className="phone-sim-page">
      <div className="sim-toolbar">
        <span>DEV DEMO • /demo/coordinator</span>
        <span>Isolated DEMO section</span>
      </div>

      <div className="phone-frame">
        <header className="top-header" style={{ borderRadius: '20px 20px 0 0' }}>
          <div className="header-bar">
            <div className="brand">
              <img src="/gvpcew-logo.png" alt="GVPCEW logo" className="brand-logo" />
              <div>
                <div className="brand-title">Attendance</div>
                <div className="brand-subtitle">Student coordinator portal</div>
              </div>
            </div>
            {user ? (
              <button type="button" className="logout-btn" onClick={handleLogout}>
                Sign out
              </button>
            ) : null}
          </div>
        </header>

        <div className="phone-body">
          {!user ? (
            <form onSubmit={handleLogin} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <h1 style={{ margin: 0, fontSize: 21, fontWeight: 800, color: 'var(--green-dark)' }}>
                  Coordinator Sign In
                </h1>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                  Separate test account (never touches real students).
                </p>
              </div>

              <div>
                <label htmlFor="demo-coord-roll" className="field-label">
                  Roll Number
                </label>
                <input
                  id="demo-coord-roll"
                  className="control-input"
                  value={rollNumber}
                  onChange={e => setRollNumber(e.target.value)}
                  disabled={loginBusy}
                />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label htmlFor="demo-coord-pin" className="field-label" style={{ marginBottom: 0 }}>
                    PIN
                  </label>
                  <span className="status-badge status-present" style={{ fontSize: 11 }}>
                    first time only
                  </span>
                </div>
                <input
                  id="demo-coord-pin"
                  className="control-input"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="Demo PIN: 123456"
                  value={pin}
                  onChange={e => setPin(e.target.value)}
                  disabled={loginBusy}
                />
              </div>

              {loginError ? <div className="error-banner">{loginError}</div> : null}

              <button type="submit" className="btn-primary" disabled={loginBusy}>
                {loginBusy ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          ) : (
            <>
              <div>
                <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800, color: 'var(--green-dark)' }}>
                  {activeSession ? 'DEMO Section live' : 'Attendance Session'}
                </h1>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                  {user.fullName} • {user.rollNumber}
                </div>
              </div>

              {error ? <div className="error-banner">{error}</div> : null}
              {info ? <div className="success-banner">{info}</div> : null}

              {!activeSession ? (
                <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div>
                    <div style={{ fontSize: 17, fontWeight: 800 }}>Start attendance session</div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3 }}>
                      Theory lasts 1 hour; Lab lasts 3 hours. Check-in code expires in 2 minutes.
                    </div>
                  </div>

                  <div>
                    <span className="field-label">Section</span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="sec-chip active" style={{ flex: 1 }}>
                        DEMO (Test Section)
                      </button>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="demo-subj" className="field-label">
                      Subject
                    </label>
                    {loadingSubjects ? (
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                        Loading subjects...
                      </div>
                    ) : (
                      <select
                        id="demo-subj"
                        className="control-select"
                        value={selectedSubjectId}
                        onChange={e => {
                          const id = e.target.value;
                          setSelectedSubjectId(id);
                          const found = subjects.find(s => s.id === id);
                          if (found) setIsLab(found.is_lab);
                        }}
                      >
                        {subjects.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.code} — {s.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div>
                    <span className="field-label">Session type</span>
                    <div className="modal-tabs">
                      <button
                        type="button"
                        className={`modal-tab ${!isLab ? 'active' : ''}`}
                        onClick={() => setIsLab(false)}
                      >
                        Theory • 1 hr
                      </button>
                      <button
                        type="button"
                        className={`modal-tab ${isLab ? 'active' : ''}`}
                        onClick={() => setIsLab(true)}
                      >
                        Lab • 3 hrs
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy || loadingSubjects}
                    onClick={handleStart}
                  >
                    {busy ? 'Starting...' : 'Start session'}
                  </button>
                </div>
              ) : (
                <>
                  <div
                    className="card"
                    style={{
                      background: 'var(--green-soft)',
                      borderColor: '#b7dcc8',
                      textAlign: 'center',
                    }}
                  >
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        color: 'var(--green-dark)',
                      }}
                    >
                      {isOpen ? 'Check-in time left' : 'Session ended'}
                    </div>
                    <div
                      style={{
                        fontSize: 44,
                        fontWeight: 800,
                        color: 'var(--green-dark)',
                        fontVariantNumeric: 'tabular-nums',
                        lineHeight: 1.15,
                        marginTop: 4,
                      }}
                    >
                      {isOpen ? formatCountdown(remainingMs) : '0:00'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                      {activeSession.subjectCode} •{' '}
                      {activeSession.sessionType === 'LAB' ? 'Lab (3 hrs)' : 'Theory (1 hr)'}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--green-dark)', marginTop: 4 }}>
                      30s Rotating Code {currentSlotInfo.slotNumber}/{currentSlotInfo.totalSlots}
                      {isOpen ? ` • rotates in ${currentSlotInfo.nextRotationSec}s` : ''}
                    </div>
                    <code className="ble-uuid-pill">
                      {currentSlotInfo.slot?.uuid || activeSession.roomCodeUuid}
                    </code>
                  </div>

                  <div className="coord-counts-grid">
                    <div className="coord-count-box">
                      <strong style={{ color: 'var(--green-text)' }}>{counts.present}</strong>
                      <span>Present</span>
                    </div>
                    {isOpen ? (
                      <>
                        <div className="coord-count-box">
                          <strong style={{ color: 'var(--amber-text)' }}>
                            {counts.cameraNotOpened}
                          </strong>
                          <span>Camera not opened</span>
                        </div>
                        <div className="coord-count-box">
                          <strong style={{ color: 'var(--red-text)' }}>{counts.faceMismatch}</strong>
                          <span>Face mismatch</span>
                        </div>
                        <div className="coord-count-box">
                          <strong>{counts.notConnected}</strong>
                          <span>Not connected</span>
                        </div>
                      </>
                    ) : (
                      <div className="coord-count-box">
                        <strong style={{ color: 'var(--red-text)' }}>{counts.absent}</strong>
                        <span>Absent</span>
                      </div>
                    )}
                  </div>

                  {isOpen ? (
                    <button
                      type="button"
                      className="btn-danger"
                      disabled={busy}
                      onClick={handleEndEarly}
                    >
                      {busy ? 'Ending...' : 'End session'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => {
                        setActiveSession(null);
                        setRoster([]);
                        setInfo(null);
                      }}
                    >
                      Start another session
                    </button>
                  )}

                  <div className="card">
                    <div style={{ fontWeight: 800, fontSize: 15 }}>
                      Demo students ({counts.total || roster.length})
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                        marginTop: 2,
                        marginBottom: 10,
                      }}
                    >
                      Live counts and names only. No photos; only faculty can correct marks.
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {roster.map(r => (
                        <div
                          key={r.studentId}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            paddingBottom: 8,
                            borderBottom: '1px solid var(--border)',
                          }}
                        >
                          <div>
                            <div style={{ fontSize: 13, fontWeight: 700 }}>{r.fullName}</div>
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                              {r.rollNumber}
                            </div>
                          </div>
                          <span className={statusClass(r.displayStatus)}>{r.displayStatus}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
