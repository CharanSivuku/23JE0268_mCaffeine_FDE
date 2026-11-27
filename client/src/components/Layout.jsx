import { useState } from 'react';
import { api } from '../api.js';

export default function Layout({ user, path, onLogout, children }) {
  const [busy, setBusy] = useState(false);

  async function handleLogout() {
    setBusy(true);
    try {
      await api.logout();
    } finally {
      window.location.hash = '';
      onLogout();
    }
  }

  const link = (href, label) => (
    <a href={`#${href}`} className={path.startsWith(href) ? 'active' : undefined}>
      {label}
    </a>
  );

  return (
    <>
      <header className="topbar">
        <div className="topbar-left">
          <span className="brand">PEP Purchase Orders</span>
          <nav>
            {user.isCreator && link('/my', 'My POs')}
            {user.isApprover && link('/approvals', 'Approvals')}
          </nav>
        </div>
        <div className="topbar-user">
          <span title={user.email}>
            {user.displayName}{' '}
            <span className="muted">({user.roles.map((r) => r[0] + r.slice(1).toLowerCase()).join(' + ')})</span>
          </span>
          <button type="button" onClick={handleLogout} disabled={busy}>
            {busy ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>
      <main className="page wide">{children}</main>
    </>
  );
}
