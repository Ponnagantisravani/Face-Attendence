import React from 'react';
import { SessionDashboardResponse, SessionSummaryItem } from '../types/attendance';
import { SessionRosterView } from './SessionRosterView';

interface Props {
  sessions: SessionSummaryItem[];
  loading: boolean;
  error: string | null;
  sectionFilter: string;
  onSectionFilterChange: (sec: string) => void;
  selectedSessionId: string | null;
  onSelectSession: (id: string | null) => void;
  dashboard: SessionDashboardResponse | null;
  dashboardLoading: boolean;
  onRefreshDashboard: () => void;
}

export const PastSessionsView: React.FC<Props> = ({
  sessions,
  loading,
  error,
  sectionFilter,
  onSectionFilterChange,
  selectedSessionId,
  onSelectSession,
  dashboard,
  dashboardLoading,
  onRefreshDashboard,
}) => {
  if (selectedSessionId && dashboard) {
    return (
      <>
        <div>
          <button
            type="button"
            className="btn-secondary"
            style={{ height: 38, padding: '0 14px', fontSize: 13 }}
            onClick={() => onSelectSession(null)}
          >
            ← Back to past sessions
          </button>
        </div>
        <SessionRosterView
          dashboard={dashboard}
          showSectionDropdown={false}
          onRefreshDashboard={onRefreshDashboard}
        />
      </>
    );
  }

  return (
    <>
      <section className="card">
        <div className="controls-row" style={{ gridTemplateColumns: 'minmax(160px, 220px)' }}>
          <select
            className="control-select"
            aria-label="Filter past sessions by section"
            value={sectionFilter}
            onChange={e => onSectionFilterChange(e.target.value)}
          >
            <option value="">All sections</option>
            <option value="1">Section 1</option>
            <option value="2">Section 2</option>
            <option value="3">Section 3</option>
            <option value="4">Section 4</option>
            {import.meta.env.DEV ? <option value="DEMO">Demo Section (Dev)</option> : null}
          </select>
        </div>
      </section>

      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}

      {loading || dashboardLoading ? (
        <div className="state-card">
          <h2 className="state-title">Loading past sessions...</h2>
        </div>
      ) : sessions.length === 0 ? (
        <div className="state-card">
          <h2 className="state-title">No past sessions yet</h2>
          <p className="state-text">
            Once a coordinator completes an attendance session, its real record will appear here.
          </p>
        </div>
      ) : (
        <div className="session-list">
          {sessions.map(s => (
            <button
              key={s.id}
              type="button"
              className="session-item-btn"
              onClick={() => onSelectSession(s.id)}
            >
              <div>
                <div style={{ fontWeight: 700, fontSize: 16 }}>
                  Section {s.section} • {s.subjectCode} — {s.subjectName}
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4 }}>
                  {s.sessionLabel || (s.sessionType === 'LAB' ? 'Lab' : 'Theory')} (
                  {s.durationMinutes} min) • {new Date(s.startedAt).toLocaleString()}
                </div>
              </div>
              <span className="status-badge status-not-connected">Ended</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
};
