// Supabase Storage over its REST API (no SDK dependency). Every call uses the
// service key, which never leaves the server. The bucket is private: objects are
// only reachable through short-lived signed URLs that this server issues after
// checking the user's permission on the PO.
import { config } from '../config/env.js';
import { HttpError } from '../utils/httpError.js';
import { logger } from '../utils/logger.js';

const encodeKey = (key) => key.split('/').map(encodeURIComponent).join('/');

function assertConfigured() {
  if (!config.supabaseUrl || !config.supabaseServiceKey) {
    throw new HttpError(503, 'File storage is not configured. Please contact the administrator.');
  }
}

function headers(extra = {}) {
  const key = config.supabaseServiceKey;
  return {
    apikey: key,
    // Legacy service_role keys are JWTs and also go in Authorization; new sb_secret_ keys only need apikey.
    ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
    ...extra,
  };
}

async function call(method, path, { body, json, extraHeaders } = {}) {
  assertConfigured();
  const res = await fetch(`${config.supabaseUrl}/storage/v1${path}`, {
    method,
    headers: headers({ ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders }),
    body: json !== undefined ? JSON.stringify(json) : body,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`Storage ${method} ${path.split('?')[0]} failed: ${res.status} ${text.slice(0, 200)}`);
    err.storageStatus = res.status;
    throw err;
  }
  return res;
}

/** One-time URL the browser PUTs the file to (bypasses Vercel's 4.5 MB body limit). */
export async function createSignedUploadUrl(key) {
  const res = await call('POST', `/object/upload/sign/${config.storageBucket}/${encodeKey(key)}`, { json: {} });
  const { url } = await res.json(); // "/object/upload/sign/<bucket>/<key>?token=..."
  return `${config.supabaseUrl}/storage/v1${url}`;
}

/**
 * Downloads an object, refusing to read more than maxBytes (+1 to detect overflow).
 * Returns { bytes: Buffer, contentType, tooLarge }.
 */
export async function downloadObject(key, maxBytes) {
  const res = await call('GET', `/object/authenticated/${config.storageBucket}/${encodeKey(key)}`);
  const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > maxBytes) {
      await res.body.cancel?.().catch(() => {});
      return { bytes: null, contentType, tooLarge: true, size: total };
    }
    chunks.push(chunk);
  }
  return { bytes: Buffer.concat(chunks), contentType, tooLarge: false, size: total };
}

export async function moveObject(sourceKey, destinationKey) {
  await call('POST', '/object/move', { json: { bucketId: config.storageBucket, sourceKey, destinationKey } });
}

export async function deleteObjects(keys) {
  if (!keys.length) return;
  try {
    await call('DELETE', `/object/${config.storageBucket}`, { json: { prefixes: keys } });
  } catch (err) {
    // Best effort: an orphaned object is harmless (private bucket), a failed request is not.
    logger.warn('Storage delete failed', { keys, error: err.message });
  }
}

/** Short-lived read URL for one object. */
export async function createSignedDownloadUrl(key, expiresIn = config.signedUrlTtlSeconds) {
  const res = await call('POST', `/object/sign/${config.storageBucket}/${encodeKey(key)}`, { json: { expiresIn } });
  const { signedURL } = await res.json();
  return `${config.supabaseUrl}/storage/v1${signedURL}`;
}

/** Idempotent bucket setup: private, 5 MB limit, PDFs only (enforced by Supabase on upload). */
export async function ensureBucket() {
  const spec = {
    public: false,
    file_size_limit: config.maxPdfBytes,
    allowed_mime_types: ['application/pdf'],
  };
  assertConfigured();
  const existing = await fetch(`${config.supabaseUrl}/storage/v1/bucket/${config.storageBucket}`, { headers: headers() });
  if (existing.status === 200) {
    await call('PUT', `/bucket/${config.storageBucket}`, { json: { id: config.storageBucket, ...spec } });
    return 'updated';
  }
  await call('POST', '/bucket', { json: { id: config.storageBucket, name: config.storageBucket, ...spec } });
  return 'created';
}

export async function getBucket() {
  const res = await call('GET', `/bucket/${config.storageBucket}`);
  return res.json();
}
