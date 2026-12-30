import React, { useMemo, useState } from 'react';
import { DisplayStatus, RosterEntry, SessionDashboardResponse } from '../types/attendance';
import { CorrectionModal } from './CorrectionModal';

const PAGE_SIZE = 12;

function statusBadgeClass(status: DisplayStatus): string {
  switch (status) {
    case 'Present':
      return 'status-badge status-present';
    case 'Face mismatch':
      return 'status-badge status-mismatch';
    case 'Camera not opened':
      return 'status-badge status-camera';
    case 'Not connected':
      return 'status-badge status-not-connected';
    default:
      return 'status-badge status-absent';
  }
}

export function formatShortTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

interface Props {
  dashboard: SessionDashboardResponse;
  sectionFilter?: string;
  onSectionFilterChange?: (value: string) => void;
  showSectionDropdown?: boolean;
  onRefreshDashboard: () => void;
}

type FilterKey = 'ALL' | DisplayStatus;

export const SessionRosterView: React.FC<Props> = ({
  dashboard,
  sectionFilter = '',
  onSectionFilterChange,
  showSectionDropdown = false,
  onRefreshDashboard,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterKey>('ALL');
  const [page, setPage] = useState(1);
  const [auditOpen, setAuditOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState<RosterEntry | null>(null);

  const isOpen = dashboard.session.codeActive;
  const { summary, roster, auditLogs } = dashboard;

  const filteredRoster = useMemo(() => {
    const q = search.trim().toLowerCase();
    return roster.filter(item => {
      if (filter !== 'ALL' && item.displayStatus !== filter) return false;
      if (!q) return true;
      return (
        item.fullName.toLowerCase().includes(q) ||
        item.rollNumber.toLowerCase().includes(q)
      );
    });
  }, [roster, filter, search]);

  const totalPages = Math.max(1, Math.ceil(filteredRoster.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filteredRoster.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const totalCount = Math.max(1, summary.totalEnrolled);
  const presentPct = (summary.presentCount / totalCount) * 100;
  const mismatchPct = (summary.faceMismatchCount / totalCount) * 100;
  const cameraPct = (summary.cameraNotOpenedCount / totalCount) * 100;

  const pills: Array<{ key: FilterKey; label: string; count: number }> = isOpen
    ? [
        { key: 'ALL', label: 'All', count: summary.totalEnrolled },
        { key: 'Present', label: 'Present', count: summary.presentCount },
        { key: 'Face mismatch', label: 'Face mismatch', count: summary.faceMismatchCount },
        {
          key: 'Camera not opened',
          label: 'Camera not opened',
          count: summary.cameraNotOpenedCount,
        },
        { key: 'Not connected', label: 'Not connected', count: summary.notConnectedCount },
      ]
    : [
        { key: 'ALL', label: 'All', count: summary.totalEnrolled },
        { key: 'Present', label: 'Present', count: summary.presentCount },
        { key: 'Absent', label: 'Absent', count: summary.absentCount },
      ];

  const handleFilterChange = (next: FilterKey) => {
    setFilter(next);
    setPage(1);
  };

  return (
    <>
      <section className="card">
        <div className="controls-row">
          {showSectionDropdown && onSectionFilterChange ? (
            <select
              className="control-select"
              aria-label="Filter by section"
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
          ) : null}
          <input
            className="control-input"
            type="search"
            placeholder="Name or roll no."
            value={search}
            onChange={e => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>

        <div style={{ marginTop: 14 }}>
          <div className="summary-stats">
            <span className="stat-green">
              <strong>{summary.presentCount}</strong> present
            </span>
            {isOpen ? (
              <>
                <span className="stat-red">
                  <strong>{summary.faceMismatchCount}</strong> face mismatch
                </span>
                <span className="stat-amber">
                  <strong>{summary.cameraNotOpenedCount}</strong> camera not opened
                </span>
                <span>
                  <strong>{summary.notConnectedCount}</strong> not connected
                </span>
              </>
            ) : (
              <span className="stat-red">
                <strong>{summary.absentCount}</strong> absent
              </span>
            )}
            <span>
              <strong>{summary.totalEnrolled}</strong> in section
            </span>
          </div>

          <div className="progress-track" aria-hidden="true">
            <div className="progress-seg-present" style={{ width: `${presentPct}%` }} />
            {isOpen ? (
              <>
                <div className="progress-seg-mismatch" style={{ width: `${mismatchPct}%` }} />
                <div className="progress-seg-camera" style={{ width: `${cameraPct}%` }} />
              </>
            ) : null}
          </div>
        </div>
      </section>

      <div className="filter-pills" role="group" aria-label="Filter students by status">
        {pills.map(p => (
          <button
            key={p.key}
            type="button"
            className={`filter-pill ${filter === p.key ? 'active' : ''}`}
            onClick={() => handleFilterChange(p.key)}
          >
            {p.label} {p.count}
          </button>
        ))}
      </div>

      <section className="table-card">
        {filteredRoster.length === 0 ? (
          <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-secondary)' }}>
            No students match this filter.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="roster-table">
              <thead>
                <tr>
                  <th className="col-index">#</th>
                  <th>Student</th>
                  <th>Status</th>
                  <th>In</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row, idx) => (
                  <tr key={row.studentId}>
                    <td className="col-index">{(safePage - 1) * PAGE_SIZE + idx + 1}</td>
                    <td>
                      <div className="student-name">{row.fullName}</div>
                      <div className="student-roll">
                        {row.rollNumber}
                        {row.markedBy === 'FACULTY' ? ' • edited' : ''}
                      </div>
                    </td>
                    <td>
                      <span className={statusBadgeClass(row.displayStatus)}>
                        {row.displayStatus}
                      </span>
                    </td>
                    <td className="time-cell">
                      {row.status === 'PRESENT' ? formatShortTime(row.markedAt) : '—'}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="correct-btn"
                        onClick={() => setEditingStudent(row)}
                      >
                        Correct
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {totalPages > 1 ? (
        <div className="pagination-row" aria-label="Pagination">
          <button
            type="button"
            className="page-btn"
            disabled={safePage <= 1}
            onClick={() => setPage(p => Math.max(1, p - 1))}
            aria-label="Previous page"
          >
            ‹
          </button>
          {Array.from({ length: totalPages }, (_, i) => i + 1).map(n => (
            <button
              key={n}
              type="button"
              className={`page-btn ${safePage === n ? 'active' : ''}`}
              onClick={() => setPage(n)}
            >
              {n}
            </button>
          ))}
          <button
            type="button"
            className="page-btn"
            disabled={safePage >= totalPages}
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            aria-label="Next page"
          >
            ›
          </button>
        </div>
      ) : null}

      <p className="privacy-note">
        No face photos are stored or displayed. Only faculty can correct marks, with a logged reason.
      </p>

      <section className="card">
        <button
          type="button"
          className="audit-toggle"
          onClick={() => setAuditOpen(prev => !prev)}
          aria-expanded={auditOpen}
        >
          <span>Audit log ({auditLogs.length})</span>
          <span>{auditOpen ? '▲' : '▼'}</span>
        </button>

        {auditOpen ? (
          auditLogs.length === 0 ? (
            <p className="state-text" style={{ marginTop: 10 }}>
              No manual corrections recorded for this session.
            </p>
          ) : (
            <div className="audit-list">
              {auditLogs.map(entry => (
                <div key={entry.id} className="audit-item">
                  <strong>
                    {entry.studentName} ({entry.studentRollNumber})
                  </strong>{' '}
                  changed from {entry.previousStatus} to {entry.newStatus}
                  <div style={{ marginTop: 4 }}>Reason: {entry.reason}</div>
                  <div className="audit-item-meta">
                    By {entry.facultyName} • {new Date(entry.changedAt).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )
        ) : null}
      </section>

      <CorrectionModal
        sessionId={dashboard.session.id}
        student={
          editingStudent
            ? {
                studentId: editingStudent.studentId,
                rollNumber: editingStudent.rollNumber,
                fullName: editingStudent.fullName,
                statusLabel: `Current status: ${editingStudent.displayStatus}`,
              }
            : null
        }
        onClose={() => setEditingStudent(null)}
        onUpdated={onRefreshDashboard}
      />
    </>
  );
};
