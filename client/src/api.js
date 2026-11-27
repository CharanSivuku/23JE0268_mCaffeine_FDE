// Same-origin API calls: Vite proxies /api locally, Vercel routes /api in production.
// The session lives in an HTTP-only cookie, which the browser sends automatically.

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `Request failed (${status})`);
    this.status = status;
    this.body = body;
  }
}

const send = (method, path, body) =>
  fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

async function request(method, path, body) {
  let res;
  try {
    res = await send(method, path, body);
  } catch {
    // A dropped connection (e.g. while a new deployment goes live). Reads are
    // safe to repeat once; writes are NOT retried automatically, because the
    // server may already have applied them.
    if (method === 'GET') {
      try {
        res = await send(method, path, body);
      } catch {
        throw new ApiError(0, { error: 'Cannot reach the server. Check your connection and try again.' });
      }
    } else {
      throw new ApiError(0, {
        error: 'The connection dropped before the server replied, so this action may or may not have been saved.',
      });
    }
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 401 && path !== '/auth/login' && path !== '/auth/me') {
    window.dispatchEvent(new Event('session-expired'));
  }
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

  listPOs: (view, status) =>
    request('GET', `/purchase-orders?view=${view}${status ? `&status=${status}` : ''}`).then((d) => d.items),
  getPO: (id) => request('GET', `/purchase-orders/${id}`).then((d) => d.purchaseOrder),
  createPO: (body) => request('POST', '/purchase-orders', body).then((d) => d.purchaseOrder),
  updatePO: (id, body) => request('PATCH', `/purchase-orders/${id}`, body).then((d) => d.purchaseOrder),
  checkPO: (body) => request('POST', '/purchase-orders/check', body).then((d) => d.checks),
  submitPO: (id) => request('POST', `/purchase-orders/${id}/submit`).then((d) => d.purchaseOrder),
  approvePO: (id, remark) => request('POST', `/purchase-orders/${id}/approve`, { remark }).then((d) => d.purchaseOrder),
  rejectPO: (id, reason) => request('POST', `/purchase-orders/${id}/reject`, { reason }).then((d) => d.purchaseOrder),

  requestPdfUpload: (id, file) =>
    request('POST', `/purchase-orders/${id}/pdf/upload-url`, { fileName: file.name, contentType: file.type, size: file.size }),
  confirmPdf: (id, key, fileName) => request('POST', `/purchase-orders/${id}/pdf/confirm`, { key, fileName }).then((d) => d.sourceFile),
  getPdfUrl: (id) => request('GET', `/purchase-orders/${id}/pdf`),
  intakeUploadUrl: (file) => request('POST', '/pdf-intake/upload-url', { fileName: file.name, contentType: file.type, size: file.size }),
  intakeExtract: (key) => request('POST', '/pdf-intake/extract', { key }).then((d) => d.extraction),
};
