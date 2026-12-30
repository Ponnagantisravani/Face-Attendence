import React, { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  closeEnrollmentWindow,
  getEnrollmentWindows,
  listFacultyStudents,
  openEnrollmentWindow,
} from '../api/client';
import { EnrollmentWindowItem, FacultyStudentItem } from '../types/attendance';
import { CorrectionModal, ModalStudentTarget } from './CorrectionModal';

function formatRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const EnrollmentWindowView: React.FC = () => {
  const [activeWindow, setActiveWindow] = useState<EnrollmentWindowItem | null>(null);
  const [history, setHistory] = useState<EnrollmentWindowItem[]>([]);
  const [selectedSection, setSelectedSection] = useState('1');
  const [windowBusy, setWindowBusy] = useState(false);
  const [windowError, setWindowError] = useState<string | null>(null);
  const [windowInfo, setWindowInfo] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());

  const [students, setStudents] = useState<FacultyStudentItem[]>([]);
  const [studentSection, setStudentSection] = useState('');
  const [search, setSearch] = useState('');
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [editingStudent, setEditingStudent] = useState<ModalStudentTarget | null>(null);

  const fetchWindows = useCallback(async () => {
    try {
      const res = await getEnrollmentWindows();
      setActiveWindow(res.activeWindow);
      setHistory(res.windows);
    } catch (err) {
      setWindowError(
        err instanceof ApiError ? err.message : 'Unable to load enrollment window status.'
      );
    }
  }, []);

  const fetchStudents = useCallback(async () => {
    setLoadingStudents(true);
    try {
      const res = await listFacultyStudents({
        section: studentSection || undefined,
        search: search.trim() || undefined,
        limit: 120,
      });
      setStudents(res.students);
    } catch (err) {
      setWindowError(err instanceof ApiError ? err.message : 'Unable to load student accounts.');
    } finally {
      setLoadingStudents(false);
    }
  }, [studentSection, search]);

  useEffect(() => {
    fetchWindows();
    const poll = setInterval(fetchWindows, 5000);
    return () => clearInterval(poll);
  }, [fetchWindows]);

  useEffect(() => {
    const t = setTimeout(fetchStudents, 200);
    return () => clearTimeout(t);
  }, [fetchStudents]);

  useEffect(() => {
    if (!activeWindow) return;
    const timer = setInterval(() => {
      const tick = Date.now();
      setNowMs(tick);
      if (tick >= new Date(activeWindow.expiresAt).getTime()) {
        fetchWindows();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeWindow, fetchWindows]);

  const handleOpen = async () => {
    setWindowBusy(true);
    setWindowError(null);
    setWindowInfo(null);
    try {
      const res = await openEnrollmentWindow(selectedSection);
      setActiveWindow(res.window);
      setNowMs(Date.now());
      setWindowInfo(
        `Enrollment window opened for Section ${res.window.section} (auto-closes in ${res.window.durationMinutes} minutes).`
      );
      fetchWindows();
    } catch (err) {
      setWindowError(err instanceof ApiError ? err.message : 'Could not open enrollment window.');
    } finally {
      setWindowBusy(false);
    }
  };

  const handleClose = async () => {
    if (!activeWindow) return;
    setWindowBusy(true);
    setWindowError(null);
    setWindowInfo(null);
    try {
      await closeEnrollmentWindow(activeWindow.id);
      setWindowInfo(`Enrollment window closed for Section ${activeWindow.section}.`);
      setActiveWindow(null);
      fetchWindows();
    } catch (err) {
      setWindowError(err instanceof ApiError ? err.message : 'Could not close enrollment window.');
    } finally {
      setWindowBusy(false);
    }
  };

  const remainingMs = activeWindow
    ? Math.max(0, new Date(activeWindow.expiresAt).getTime() - nowMs)
    : 0;

  return (
    <>
      <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 19, fontWeight: 800, color: 'var(--green-dark)' }}>
            15-Minute Enrollment Window
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            First-time student and coordinator logins and face enrollment are allowed ONLY while an
            enrollment window is open for their section. Only one section can be open at a time, and
            it closes automatically after 15 minutes.
          </p>
        </div>

        {windowError ? <div className="error-banner">{windowError}</div> : null}
        {windowInfo ? <div className="success-banner">{windowInfo}</div> : null}

        {activeWindow ? (
          <div
            style={{
              background: 'var(--green-soft)',
              border: '1px solid #b7dcc8',
              borderRadius: 12,
              padding: 16,
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <div>
              <span className="session-pill" style={{ background: '#ffffff' }}>
                <span className="session-dot" />
                Section {activeWindow.section} OPEN
              </span>
              <div
                style={{
                  fontSize: 32,
                  fontWeight: 800,
                  color: 'var(--green-dark)',
                  fontVariantNumeric: 'tabular-nums',
                  marginTop: 6,
                }}
              >
                {formatRemaining(remainingMs)} left
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Auto-closes at {new Date(activeWindow.expiresAt).toLocaleTimeString()}
              </div>
            </div>
            <button
              type="button"
              className="btn-danger"
              disabled={windowBusy}
              onClick={handleClose}
            >
              {windowBusy ? 'Closing...' : 'Close window early'}
            </button>
          </div>
        ) : (
          <div className="controls-row">
            <select
              className="control-select"
              aria-label="Select section for enrollment window"
              value={selectedSection}
              onChange={e => setSelectedSection(e.target.value)}
              disabled={windowBusy}
            >
              <option value="1">Section 1</option>
              <option value="2">Section 2</option>
              <option value="3">Section 3</option>
              <option value="4">Section 4</option>
              {import.meta.env.DEV ? <option value="DEMO">Demo Section</option> : null}
            </select>
            <button
              type="button"
              className="btn-primary"
              disabled={windowBusy}
              onClick={handleOpen}
            >
              {windowBusy
                ? 'Opening...'
                : `Open 15-min window for Section ${selectedSection}`}
            </button>
          </div>
        )}

        {history.length > 0 ? (
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 6 }}>
              Recent windows
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {history.slice(0, 5).map(w => (
                <div
                  key={w.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span>
                    <strong>Section {w.section}</strong> • {w.status}
                  </span>
                  <span>
                    Opened {new Date(w.openedAt).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: 'var(--green-dark)' }}>
            Student & Coordinator Accounts
          </h2>
          <p style={{ margin: '3px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            Reset a user’s phone binding, face template, or password with a logged audit reason.
          </p>
        </div>

        <div className="controls-row">
          <select
            className="control-select"
            aria-label="Filter students by section"
            value={studentSection}
            onChange={e => setStudentSection(e.target.value)}
          >
            <option value="">All sections</option>
            <option value="1">Section 1</option>
            <option value="2">Section 2</option>
            <option value="3">Section 3</option>
            <option value="4">Section 4</option>
          </select>
          <input
            className="control-input"
            type="search"
            placeholder="Search name or roll number..."
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>

        <div className="table-card">
          <div className="table-wrap">
            <table className="roster-table">
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Sec</th>
                  <th>Face</th>
                  <th>Phone</th>
                  <th>Password</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {loadingStudents ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>
                      Loading accounts...
                    </td>
                  </tr>
                ) : students.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>
                      No matching student accounts found.
                    </td>
                  </tr>
                ) : (
                  students.map(s => (
                    <tr key={s.id}>
                      <td>
                        <div className="student-name">{s.fullName}</div>
                        <div className="student-roll">
                          {s.rollNumber}
                          {s.roles.includes('coordinator') ? ' • Coordinator' : ''}
                        </div>
                      </td>
                      <td>{s.section || '—'}</td>
                      <td>
                        <span className={`status-badge ${s.faceEnrolled ? 'status-present' : 'status-not-connected'}`}>
                          {s.faceEnrolled ? 'Enrolled' : 'Pending'}
                        </span>
                      </td>
                      <td>
                        <span className={`status-badge ${s.deviceBound ? 'status-present' : 'status-not-connected'}`}>
                          {s.deviceBound ? 'Bound' : 'Unbound'}
                        </span>
                      </td>
                      <td>
                        <span className={`status-badge ${s.mustChangePassword ? 'status-camera' : 'status-present'}`}>
                          {s.mustChangePassword ? 'First-time' : 'Personal'}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="correct-btn"
                          onClick={() =>
                            setEditingStudent({
                              studentId: s.id,
                              rollNumber: s.rollNumber,
                              fullName: s.fullName,
                              statusLabel: `Section ${s.section || '—'}`,
                            })
                          }
                        >
                          Manage
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <CorrectionModal
        student={editingStudent}
        onClose={() => setEditingStudent(null)}
        onUpdated={fetchStudents}
      />
    </>
  );
};
