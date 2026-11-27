import { useState } from 'react';
import { api } from '../api.js';
import SystemStatus from '../components/SystemStatus.jsx';

const ROLE_LABEL = { CREATOR: 'Creator', APPROVER: 'Approver' };

export default function HomePage({ user, onLogout }) {
  const [busy, setBusy] = useState(false);

  async function handleLogout() {
    setBusy(true);
    try {
      await api.logout();
    } finally {
      onLogout();
    }
  }

  return (
    <>
      <header className="topbar">
        <span className="brand">PEP Brands · Purchase Orders</span>
        <div className="topbar-user">
          <span>
            {user.displayName} <span className="muted">({user.username})</span>
          </span>
          <button type="button" onClick={handleLogout} disabled={busy}>
            {busy ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>

      <main className="page">
        <h1>Welcome, {user.displayName}</h1>
        <p className="muted">
          Signed in as <strong>{user.username}</strong> · {user.email}
        </p>
        <div className="roles">
          {user.roles.map((r) => (
            <span key={r} className="pill ok">
              {ROLE_LABEL[r] ?? r}
            </span>
          ))}
        </div>
        <p className="lede">
          {user.isCreator && user.isApprover
            ? 'You can raise POs and decide POs raised by others, but never your own.'
            : user.isApprover
              ? 'You decide POs submitted by creators.'
              : 'You raise POs and submit them for approval.'}
        </p>

        <SystemStatus />
      </main>
    </>
  );
}
