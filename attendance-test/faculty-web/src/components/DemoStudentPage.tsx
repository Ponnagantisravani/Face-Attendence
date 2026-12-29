import React, { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  clearStoredToken,
  DiscoveredDemoSession,
  discoverDemoRoomCode,
  enrollFace,
  getMe,
  getMyAttendanceStats,
  getStoredToken,
  loginWithRollNumber,
  setStoredToken,
  submitAttendanceMark,
} from '../api/client';
import { PortalUser, StudentStatsResponse } from '../types/attendance';
import { FaceCaptureModal } from './FaceCaptureModal';

const DEMO_STUDENT_ROLLS = ['DEMO-STU-01', 'DEMO-STU-02', 'DEMO-STU-03', 'DEMO-STU-04'] as const;

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export const DemoStudentPage: React.FC = () => {
  const [user, setUser] = useState<PortalUser | null>(null);
  const [booting, setBooting] = useState(true);

  const [rollNumber, setRollNumber] = useState<string>('DEMO-STU-01');
  const [pin, setPin] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [foundSession, setFoundSession] = useState<DiscoveredDemoSession | null>(null);
  const [alreadyMarked, setAlreadyMarked] = useState(false);
  const [findingClass, setFindingClass] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const [stats, setStats] = useState<StudentStatsResponse | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);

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
        if (active && res.user.section === 'DEMO' && res.user.role === 'student') {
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

  const loadStats = useCallback(async () => {
    setLoadingStats(true);
    try {
      const data = await getMyAttendanceStats();
      setStats(data);
    } catch {
      // ignore
    } finally {
      setLoadingStats(false);
    }
  }, []);

  useEffect(() => {
    if (user) {
      loadStats();
    }
  }, [user, loadStats]);

  useEffect(() => {
    if (!foundSession) return;
    const timer = setInterval(() => {
      const tick = Date.now();
      setNowMs(tick);
      if (tick >= new Date(foundSession.codeExpiresAt).getTime()) {
        setFoundSession(null);
        setCameraOpen(false);
        loadStats();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [foundSession, loadStats]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginBusy(true);
    try {
      const res = await loginWithRollNumber({
        rollNumber,
        pin: pin.trim() || undefined,
        expectedRole: 'student',
      });
      if (res.user.section !== 'DEMO') {
        throw new ApiError(
          'Use one of DEMO-STU-01 .. DEMO-STU-04 on this demo page so real student accounts stay untouched.',
          403,
          'DEMO_ONLY'
        );
      }
      setStoredToken(res.token, res.deviceId);
      setUser(res.user);
      setFoundSession(null);
      setAlreadyMarked(false);
      setActionError(null);
      setActionSuccess(null);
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

  // Simulated Bluetooth: "Class found" button fetches the REAL current 30s rotating room code
  const handleClassFound = async () => {
    setFindingClass(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await discoverDemoRoomCode();
      if (!res.found || !res.session) {
        setFoundSession(null);
        setActionError('No active DEMO session found. Start a session on /demo/coordinator first.');
        return;
      }
      setNowMs(Date.now());
      setFoundSession(res.session);
      setAlreadyMarked(Boolean(res.alreadyMarked));
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not check active room code.');
    } finally {
      setFindingClass(false);
    }
  };

  const handleEnrollSubmit = async (params: {
    embedding: number[];
    consentAccepted: boolean;
  }) => {
    setBusy(true);
    setActionError(null);
    try {
      await enrollFace({
        consentAccepted: params.consentAccepted,
        embedding: params.embedding,
        modelVersion: 'browser-faceapi-128d',
      });
      if (user) {
        setUser({ ...user, consentGiven: true, faceEnrolled: true });
      }
      setActionSuccess('Face enrolled in separate demo table (encrypted, zero photos saved).');
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Face enrollment failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckInSubmit = async (params: {
    embedding: number[];
    livenessChallenge: 'BLINK';
    livenessPassed: boolean;
  }) => {
    if (!foundSession) return;
    setBusy(true);
    setActionError(null);
    try {
      // Refresh real current 30s rotating room code right before submitting in case 30s slot rotated while blinking
      const latest = await discoverDemoRoomCode();
      const roomCodeUuid = latest.session?.currentRoomCodeUuid || foundSession.currentRoomCodeUuid;

      const res = await submitAttendanceMark(foundSession.id, {
        roomCodeUuid,
        embedding: params.embedding,
        livenessChallenge: params.livenessChallenge,
        livenessPassed: params.livenessPassed,
      });
      setAlreadyMarked(true);
      setCameraOpen(false);
      setActionSuccess(
        `Marked Present! Server cosine similarity: ${(res.similarityScore * 100).toFixed(1)}%`
      );
      loadStats();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Check-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = () => {
    clearStoredToken();
    setUser(null);
    setFoundSession(null);
    setCameraOpen(false);
    setActionError(null);
    setActionSuccess(null);
  };

  if (booting) {
    return (
      <div className="phone-sim-page">
        <div className="state-card">Loading Demo Student...</div>
      </div>
    );
  }

  const remainingMs = foundSession
    ? Math.max(0, new Date(foundSession.codeExpiresAt).getTime() - nowMs)
    : 0;

  return (
    <div className="phone-sim-page">
      <div className="sim-toolbar">
        <span>DEV DEMO • /demo/student</span>
        <span>Tab-isolated login</span>
      </div>

      <div className="phone-frame">
        <header className="top-header" style={{ borderRadius: '20px 20px 0 0' }}>
          <div className="header-bar">
            <div className="brand">
              <img src="/gvpcew-logo.png" alt="GVPCEW logo" className="brand-logo" />
              <div className="brand-title">Attendance</div>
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
                  Demo Student Sign In
                </h1>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                  Pick one of the 4 isolated test students:
                </p>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                {DEMO_STUDENT_ROLLS.map(r => (
                  <button
                    key={r}
                    type="button"
                    className={`filter-pill ${rollNumber === r ? 'active' : ''}`}
                    style={{ fontSize: 12, padding: '8px 6px' }}
                    onClick={() => {
                      setRollNumber(r);
                      setLoginError(null);
                    }}
                  >
                    {r}
                  </button>
                ))}
              </div>

              <div>
                <label htmlFor="demo-stu-roll" className="field-label">
                  Roll Number
                </label>
                <input
                  id="demo-stu-roll"
                  className="control-input"
                  value={rollNumber}
                  onChange={e => setRollNumber(e.target.value)}
                  disabled={loginBusy}
                />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label htmlFor="demo-stu-pin" className="field-label" style={{ marginBottom: 0 }}>
                    PIN
                  </label>
                  <span className="status-badge status-present" style={{ fontSize: 11 }}>
                    first time only
                  </span>
                </div>
                <input
                  id="demo-stu-pin"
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
                <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800, color: 'var(--green-dark)' }}>
                  My attendance
                </h1>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--green-primary)', marginTop: 2 }}>
                  {user.fullName}, Section DEMO ({user.rollNumber})
                </div>
              </div>

              {actionSuccess ? <div className="success-banner">{actionSuccess}</div> : null}

              {!user.faceEnrolled ? (
                <FaceCaptureModal
                  mode="enroll"
                  busy={busy}
                  error={actionError}
                  onSubmitEmbedding={handleEnrollSubmit}
                />
              ) : cameraOpen && foundSession ? (
                <FaceCaptureModal
                  mode="checkin"
                  subjectLabel={foundSession.subjectCode}
                  busy={busy}
                  error={actionError}
                  onCancel={() => {
                    setCameraOpen(false);
                    setActionError(null);
                  }}
                  onSubmitEmbedding={handleCheckInSubmit}
                />
              ) : (
                <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {alreadyMarked ? (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ fontWeight: 800, fontSize: 16 }}>
                          {foundSession?.subjectName || 'Session'}
                        </div>
                        <span className="status-badge status-present">Present</span>
                      </div>
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                        Your attendance has been verified and recorded on the server.
                      </div>
                    </>
                  ) : foundSession ? (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ fontWeight: 800, fontSize: 16 }}>
                          {foundSession.subjectName}
                        </div>
                        <div
                          style={{
                            fontWeight: 800,
                            color: 'var(--green-primary)',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {formatCountdown(remainingMs)} left
                        </div>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--green-text)', fontWeight: 600 }}>
                        ✓ Simulated Bluetooth connected — real rotating code (Slot {foundSession.slotNumber}/
                        {foundSession.totalSlots}) ready
                      </div>
                      {actionError ? <div className="error-banner">{actionError}</div> : null}
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => {
                          setActionError(null);
                          setCameraOpen(true);
                        }}
                      >
                        Open camera and check in
                      </button>
                    </>
                  ) : (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ fontWeight: 700, fontSize: 16 }}>Simulated Bluetooth</div>
                        <span className="status-badge status-not-connected">Not connected</span>
                      </div>
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                        Start a session on <strong>/demo/coordinator</strong>, then tap{' '}
                        <strong>Class found</strong> to grab the real current room code.
                      </div>
                      {actionError ? <div className="error-banner">{actionError}</div> : null}
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={findingClass}
                        onClick={handleClassFound}
                      >
                        {findingClass ? 'Checking active room code...' : 'Class found'}
                      </button>
                      <button type="button" className="btn-primary" disabled>
                        Open camera and check in
                      </button>
                    </>
                  )}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div className="card">
                  <div
                    style={{
                      fontSize: 28,
                      fontWeight: 800,
                      color: 'var(--green-text)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {stats?.overallPercentage !== null && stats?.overallPercentage !== undefined
                      ? `${stats.overallPercentage}%`
                      : '—'}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                    Overall attendance
                  </div>
                </div>
                <div className="card">
                  <div
                    style={{
                      fontSize: 28,
                      fontWeight: 800,
                      color: 'var(--red-text)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {stats ? stats.subjectsBelow75 : '—'}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                    Subjects below 75%
                  </div>
                </div>
              </div>

              <section className="table-card">
                <table className="roster-table">
                  <thead>
                    <tr>
                      <th>Subject</th>
                      <th style={{ textAlign: 'center' }}>Attended</th>
                      <th style={{ textAlign: 'right' }}>%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loadingStats ? (
                      <tr>
                        <td colSpan={3} style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>
                          Loading records...
                        </td>
                      </tr>
                    ) : !stats || stats.subjects.length === 0 ? (
                      <tr>
                        <td
                          colSpan={3}
                          style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: 18 }}
                        >
                          No attendance records yet.
                        </td>
                      </tr>
                    ) : (
                      stats.subjects.map(subj => {
                        const low = subj.percentage !== null && subj.percentage < 75;
                        return (
                          <tr key={subj.subjectId}>
                            <td>
                              <div className="student-name">{subj.subjectName}</div>
                              <div className="student-roll">{subj.subjectCode}</div>
                            </td>
                            <td style={{ textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                              {subj.attended}/{subj.total}
                            </td>
                            <td
                              style={{
                                textAlign: 'right',
                                fontWeight: 800,
                                fontVariantNumeric: 'tabular-nums',
                                color: low ? 'var(--red-text)' : 'var(--green-text)',
                              }}
                            >
                              {subj.percentage !== null ? `${subj.percentage}%` : '—'}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
