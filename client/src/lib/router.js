import { useEffect, useState } from 'react';

// Tiny hash router: #/my, #/approvals, #/pos/new, #/pos/:id, #/pos/:id/edit.
// Hash URLs need no server rewrites and survive reloads on Vercel.
export function useHashPath() {
  const [path, setPath] = useState(() => window.location.hash.slice(1) || '/');
  useEffect(() => {
    const onChange = () => {
      setPath(window.location.hash.slice(1) || '/');
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return path;
}

export const navigate = (to) => {
  window.location.hash = to;
};

export function matchRoute(path) {
  let m;
  if (path === '/my') return { name: 'my' };
  if (path === '/approvals') return { name: 'approvals' };
  if (path === '/pos/new') return { name: 'new' };
  if ((m = /^\/pos\/([a-f0-9]{24})\/edit$/.exec(path))) return { name: 'edit', id: m[1] };
  if ((m = /^\/pos\/([a-f0-9]{24})$/.exec(path))) return { name: 'detail', id: m[1] };
  return { name: 'home' };
}
