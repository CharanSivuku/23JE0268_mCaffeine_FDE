import { confirmUpload, getDownloadUrl, requestUpload } from '../services/pdf.service.js';

// POST /api/purchase-orders/:id/pdf/upload-url  { fileName, contentType, size }
export async function uploadUrl(req, res) {
  res.json(await requestUpload(req.user, req.params.id, req.body ?? {}));
}

// POST /api/purchase-orders/:id/pdf/confirm  { key, fileName }
export async function confirm(req, res) {
  res.json({ sourceFile: await confirmUpload(req.user, req.params.id, req.body ?? {}) });
}

// GET /api/purchase-orders/:id/pdf  -> { url, expiresIn }  (never cached)
export async function download(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json(await getDownloadUrl(req.user, req.params.id));
}
