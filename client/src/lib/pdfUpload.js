import { api, ApiError } from '../api.js';

export const MAX_PDF_BYTES = 5 * 1024 * 1024;

/**
 * Quick checks in the browser for instant feedback. The server repeats every
 * check on the uploaded bytes, so these are a convenience, not the control.
 */
export async function precheckPdf(file) {
  if (!file) return 'Choose a PDF file.';
  if (file.size === 0) return 'The file is empty.';
  if (file.size > MAX_PDF_BYTES) return `The file is ${(file.size / 1048576).toFixed(1)} MB. The limit is 5 MB.`;
  const head = new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer());
  if (file.type !== 'application/pdf' || !head.includes('%PDF-')) return 'Only PDF files can be uploaded.';
  return null;
}

/**
 * 1. ask the API for a one-time upload URL (permission + size + type checked there),
 * 2. PUT the file straight to the private bucket (Vercel caps request bodies at 4.5 MB),
 * 3. ask the API to verify the stored bytes and attach the file to the PO.
 */
export async function uploadPdf(poId, file) {
  const problem = await precheckPdf(file);
  if (problem) throw new ApiError(400, { error: problem });

  const { key, uploadUrl } = await api.requestPdfUpload(poId, file);
  await putFile(uploadUrl, file);
  return api.confirmPdf(poId, key, file.name);
}

/**
 * PDF-first flow for a new PO: upload to the creator's intake area, then ask the
 * server to read it. Returns { key, extraction }; the key is attached on save.
 */
export async function uploadForExtraction(file) {
  const problem = await precheckPdf(file);
  if (problem) throw new ApiError(400, { error: problem });
  const { key, uploadUrl } = await api.intakeUploadUrl(file);
  await putFile(uploadUrl, file);
  return { key, extraction: await api.intakeExtract(key) };
}

async function putFile(uploadUrl, file) {
  let res;
  try {
    res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf', 'x-upsert': 'false' },
      body: file,
    });
  } catch {
    throw new ApiError(0, { error: 'The upload was interrupted. Please try again.' });
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const tooBig = res.status === 413 || /size|large/i.test(body?.message ?? body?.error ?? '');
    throw new ApiError(res.status, { error: tooBig ? 'The file is larger than 5 MB.' : 'The storage service rejected the file.' });
  }
}

/** Opens a fresh short-lived signed link. The tab is opened first so pop-up blockers allow it. */
export async function openPdf(poId) {
  const tab = window.open('', '_blank');
  try {
    const { url } = await api.getPdfUrl(poId);
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    } else {
      window.location.href = url;
    }
  } catch (err) {
    tab?.close();
    throw err;
  }
}
