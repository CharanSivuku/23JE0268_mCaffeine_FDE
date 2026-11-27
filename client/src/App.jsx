import { useEffect, useState } from 'react';
import { api } from './api.js';
import Layout from './components/Layout.jsx';
import { matchRoute, navigate, useHashPath } from './lib/router.js';
import ApprovalsPage from './pages/ApprovalsPage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import MyPOsPage from './pages/MyPOsPage.jsx';
import PODetailPage from './pages/PODetailPage.jsx';
import POFormPage from './pages/POFormPage.jsx';

export default function App() {
  // undefined = still checking the session, null = logged out
  const [user, setUser] = useState(undefined);
  const path = useHashPath();

  useEffect(() => {
    api
      .me()
      .then(({ user }) => setUser(user))
      .catch(() => setUser(null));
    const onExpired = () => setUser(null);
    window.addEventListener('session-expired', onExpired);
    return () => window.removeEventListener('session-expired', onExpired);
  }, []);

  if (user === undefined) return <div className="center muted">Loading…</div>;
  if (!user) return <LoginPage onLogin={setUser} />;

  const route = matchRoute(path);
  const home = user.isCreator ? '/my' : '/approvals';
  let page;
  switch (route.name) {
    case 'my':
      page = user.isCreator ? <MyPOsPage /> : null;
      break;
    case 'approvals':
      page = user.isApprover ? <ApprovalsPage user={user} /> : null;
      break;
    case 'new':
      page = user.isCreator ? <POFormPage key="new" /> : null;
      break;
    case 'edit':
      page = <POFormPage key={route.id} id={route.id} />;
      break;
    case 'detail':
      page = <PODetailPage key={route.id} id={route.id} user={user} />;
      break;
    default:
      page = null;
  }
  if (!page) {
    // Unknown route, or a page this user's roles don't include: go to their home page.
    queueMicrotask(() => navigate(home));
    return null;
  }

  return (
    <Layout user={user} path={path} onLogout={() => setUser(null)}>
      {page}
    </Layout>
  );
}
