// Same-origin API calls: Vite proxies /api locally, Vercel routes /api in production.
export async function fetchHealth() {
  const res = await fetch('/api/health', { headers: { Accept: 'application/json' } });
  const body = await res.json().catch(() => ({}));
  return { httpStatus: res.status, ...body };
}
