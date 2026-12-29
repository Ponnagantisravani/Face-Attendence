import React, { useState } from 'react';
import { ApiError, getApiBaseDisplay, loginFaculty, setStoredToken } from '../api/client';
import { PortalUser } from '../types/attendance';

interface Props {
  onLoggedIn: (user: PortalUser) => void;
}

export const LoginPage: React.FC<Props> = ({ onLoggedIn }) => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError('Enter your faculty email and password.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await loginFaculty(identifier, password);
      setStoredToken(res.token);
      onLoggedIn(res.user);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to sign in right now. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-shell">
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
          </div>
        </div>
      </header>

      <main className="login-main">
        <form className="login-card" onSubmit={handleSubmit}>
          {import.meta.env.DEV ? (
            <div className="three-tab-strip">
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--green-dark)' }}>
                Dev Demo Pages (disabled in production):
              </div>
              <div className="three-tab-links">
                <a href="/demo/coordinator" target="_blank" rel="noreferrer">
                  /demo/coordinator ↗
                </a>
                <a href="/demo/student" target="_blank" rel="noreferrer">
                  /demo/student ↗
                </a>
              </div>
            </div>
          ) : null}

          <div>
            <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800, color: 'var(--green-dark)' }}>
              Faculty Sign In
            </h1>
            <p style={{ margin: '6px 0 0', fontSize: 14, color: 'var(--text-secondary)' }}>
              View live sessions, student attendance, and audit corrections.
            </p>
          </div>

          <div>
            <label htmlFor="faculty-id" className="field-label">
              Email or Faculty ID
            </label>
            <input
              id="faculty-id"
              className="control-input"
              type="text"
              autoComplete="username"
              placeholder="faculty1@college.test or 324103210170"
              value={identifier}
              onChange={e => setIdentifier(e.target.value)}
              disabled={submitting}
            />
          </div>

          <div>
            <label htmlFor="faculty-password" className="field-label">
              Password
            </label>
            <input
              id="faculty-password"
              className="control-input"
              type="password"
              autoComplete="current-password"
              placeholder="Enter password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              disabled={submitting}
            />
          </div>

          {error ? (
            <div className="error-banner" role="alert">
              {error}
            </div>
          ) : null}

          <button className="btn-primary" type="submit" disabled={submitting}>
            {submitting ? 'Signing in...' : 'Sign in'}
          </button>

          <p className="privacy-note">
            Connected to {getApiBaseDisplay()}. No face photos are stored or shown.
          </p>
        </form>
      </main>
    </div>
  );
};
