// Idempotent: creates or updates the private PDF bucket (5 MB, application/pdf only).
// Usage: npm run storage:setup   (SUPABASE_BUCKET selects the bucket, default po-pdfs)
import { config } from '../config/env.js';
import { ensureBucket, getBucket } from '../services/storage.service.js';

try {
  const result = await ensureBucket();
  const b = await getBucket();
  console.log(`bucket "${config.storageBucket}" ${result}: public=${b.public} file_size_limit=${b.file_size_limit} allowed_mime_types=${JSON.stringify(b.allowed_mime_types)}`);
} catch (err) {
  console.error('Storage setup failed:', err.message);
  process.exitCode = 1;
}
