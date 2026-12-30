import React, { useEffect, useRef, useState } from 'react';
import {
  ApiError,
  overrideStudentMark,
  resetStudentDevice,
  resetStudentFace,
  resetStudentPassword,
} from '../api/client';

type TabKey = 'mark' | 'device' | 'face' | 'password';

export interface ModalStudentTarget {
  studentId: string;
  rollNumber: string;
  fullName: string;
  statusLabel?: string;
}

interface Props {
  sessionId?: string;
  student: ModalStudentTarget | null;
  onClose: () => void;
  onUpdated: () => void;
}

export const CorrectionModal: React.FC<Props> = ({ sessionId, student, onClose, onUpdated }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<TabKey>(sessionId ? 'mark' : 'device');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (student) {
      setTab(sessionId ? 'mark' : 'device');
      setReason('');
      setError(null);
      setSuccessMsg(null);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [student, sessionId]);

  const handleMarkOverride = async (newStatus: 'PRESENT' | 'ABSENT') => {
    if (!student || !sessionId) return;
    if (reason.trim().length < 3) {
      setError('Enter a reason (at least 3 characters) before saving.');
      return;
    }

    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await overrideStudentMark(sessionId, {
        studentId: student.studentId,
        newStatus,
        reason: reason.trim(),
      });
      onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update mark.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetDevice = async () => {
    if (!student) return;
    if (reason.trim().length < 3) {
      setError('Enter a reason (at least 3 characters) to reset device binding.');
      return;
    }

    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await resetStudentDevice(student.studentId, reason.trim());
      setSuccessMsg('Phone binding has been reset. Action logged in audit trail.');
      setReason('');
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reset device.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetFace = async () => {
    if (!student) return;
    if (reason.trim().length < 3) {
      setError('Enter a reason (at least 3 characters) to reset face enrollment.');
      return;
    }

    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await resetStudentFace(student.studentId, reason.trim());
      setSuccessMsg('Face enrollment reset. Student can re-enroll during the next open enrollment window.');
      setReason('');
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reset face enrollment.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async () => {
    if (!student) return;
    if (reason.trim().length < 3) {
      setError('Enter a reason (at least 3 characters) to reset password.');
      return;
    }

    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await resetStudentPassword(student.studentId, reason.trim());
      setSuccessMsg(
        'Password reset to first-time enrollment state. Student must sign in during an open enrollment window and set a new personal password.'
      );
      setReason('');
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reset password.');
    } finally {
      setBusy(false);
    }
  };

  const selectTab = (next: TabKey) => {
    setTab(next);
    setError(null);
    setSuccessMsg(null);
  };

  return (
    <dialog
      ref={dialogRef}
      className="modal-dialog"
      onCancel={e => {
        e.preventDefault();
        onClose();
      }}
      onClick={e => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      {student ? (
        <div className="modal-content">
          <div className="modal-header">
            <div>
              <h2 className="modal-title">{student.fullName}</h2>
              <div className="student-roll">
                {student.rollNumber}
                {student.statusLabel ? ` • ${student.statusLabel}` : ''}
              </div>
            </div>
            <button type="button" className="modal-close" aria-label="Close" onClick={onClose}>
              ×
            </button>
          </div>

          <div className="modal-tabs" role="tablist" style={{ flexWrap: 'wrap' }}>
            {sessionId ? (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'mark'}
                className={`modal-tab ${tab === 'mark' ? 'active' : ''}`}
                onClick={() => selectTab('mark')}
              >
                Mark
              </button>
            ) : null}
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'device'}
              className={`modal-tab ${tab === 'device' ? 'active' : ''}`}
              onClick={() => selectTab('device')}
            >
              Device
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'face'}
              className={`modal-tab ${tab === 'face' ? 'active' : ''}`}
              onClick={() => selectTab('face')}
            >
              Face
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'password'}
              className={`modal-tab ${tab === 'password' ? 'active' : ''}`}
              onClick={() => selectTab('password')}
            >
              Password
            </button>
          </div>

          <div>
            <label htmlFor="correction-reason" className="field-label">
              Reason (required for audit log)
            </label>
            <textarea
              id="correction-reason"
              className="modal-textarea"
              placeholder={
                tab === 'mark'
                  ? 'e.g. Present in front row, phone battery died'
                  : tab === 'device'
                  ? 'e.g. Student replaced lost phone'
                  : tab === 'face'
                  ? 'e.g. Re-enroll in better lighting'
                  : 'e.g. Student forgot personal password'
              }
              value={reason}
              onChange={e => setReason(e.target.value)}
              disabled={busy}
            />
          </div>

          {error ? (
            <div className="error-banner" role="alert">
              {error}
            </div>
          ) : null}

          {successMsg ? <div className="success-banner">{successMsg}</div> : null}

          {tab === 'mark' && sessionId ? (
            <div className="modal-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() => handleMarkOverride('PRESENT')}
              >
                Mark present
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => handleMarkOverride('ABSENT')}
              >
                Mark absent
              </button>
            </div>
          ) : tab === 'device' ? (
            <button
              type="button"
              className="btn-danger"
              disabled={busy}
              onClick={handleResetDevice}
            >
              {busy ? 'Resetting...' : 'Reset phone binding'}
            </button>
          ) : tab === 'face' ? (
            <button
              type="button"
              className="btn-danger"
              disabled={busy}
              onClick={handleResetFace}
            >
              {busy ? 'Resetting...' : 'Reset face enrollment'}
            </button>
          ) : (
            <button
              type="button"
              className="btn-danger"
              disabled={busy}
              onClick={handleResetPassword}
            >
              {busy ? 'Resetting...' : 'Reset password to first-time state'}
            </button>
          )}
        </div>
      ) : null}
    </dialog>
  );
};
