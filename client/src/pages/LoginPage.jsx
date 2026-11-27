import { useState } from 'react';
import { api } from '../api.js';
import SystemStatus from '../components/SystemStatus.jsx';

export default function LoginPage({ onLogin }) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!identifier.trim() || !password) {
      setError('Enter your username or email and your password.');
      return;
    }
    setBusy(true);
    try {
      const { user } = await api.login(identifier.trim(), password);
      onLogin(user);
    } catch (err) {
      setError(err.message);
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-card">
        <p className="eyebrow">PEP Brands</p>
        <h1>Purchase Orders</h1>
        <p className="muted">Sign in with your username or email.</p>

        <form onSubmit={handleSubmit} noValidate>
          <label htmlFor="identifier">Username or email</label>
          <input
            id="identifier"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            disabled={busy}
            autoFocus
          />

          <label htmlFor="password">Password</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
          />

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
      <SystemStatus compact />
    </main>
  );
}
