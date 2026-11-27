import { useEffect, useState } from 'react';
import { api } from './api.js';
import LoginPage from './pages/LoginPage.jsx';
import HomePage from './pages/HomePage.jsx';

export default function App() {
  // undefined = still checking the session, null = logged out
  const [user, setUser] = useState(undefined);

  useEffect(() => {
    api
      .me()
      .then(({ user }) => setUser(user))
      .catch(() => setUser(null));
  }, []);

  if (user === undefined) {
    return <div className="center muted">Loading…</div>;
  }
  if (!user) {
    return <LoginPage onLogin={setUser} />;
  }
  return <HomePage user={user} onLogout={() => setUser(null)} />;
}
