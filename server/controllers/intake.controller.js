import { extractIntake, requestIntakeUpload } from '../services/pdf.service.js';

// POST /api/pdf-intake/upload-url  { fileName, contentType, size }
export async function intakeUploadUrl(req, res) {
  res.json(await requestIntakeUpload(req.user, req.body ?? {}));
}

// POST /api/pdf-intake/extract  { key }
export async function intakeExtract(req, res) {
  res.json({ extraction: await extractIntake(req.user, req.body ?? {}) });
}
