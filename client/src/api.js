// Same-origin API calls: Vite proxies /api locally, Vercel routes /api in production.
// The session lives in an HTTP-only cookie, which the browser sends automatically.

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `Request failed (${status})`);
    this.status = status;
    this.body = body;
  }
}

async function request(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, { error: 'Cannot reach the server. Check your connection.' });
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export const api = {
  health: async () => {
    const res = await fetch('/api/health', { headers: { Accept: 'application/json' } });
    return { httpStatus: res.status, ...(await res.json().catch(() => ({}))) };
  },
  me: () => request('GET', '/auth/me'),
  login: (identifier, password) => request('POST', '/auth/login', { identifier, password }),
  logout: () => request('POST', '/auth/logout'),
};
