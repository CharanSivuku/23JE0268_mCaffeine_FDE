import mongoose from 'mongoose';

// Server-side cache of extraction results, keyed by the file's SHA-256 and the
// extractor version. The same PDF is read at intake (to fill the form) and again
// when it is attached on save; with OCR that second pass would cost seconds.
// Entries expire after a day. Keyed by content, so a client cannot inject results.
const extractionCacheSchema = new mongoose.Schema(
  {
    sha256: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    version: { type: String, required: true },
    result: { type: mongoose.Schema.Types.Mixed, required: true },
    createdAt: { type: Date, default: Date.now },
  },
  { versionKey: false },
);
extractionCacheSchema.index({ sha256: 1, version: 1 }, { unique: true });
extractionCacheSchema.index({ createdAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });

export const ExtractionCache = mongoose.models.ExtractionCache || mongoose.model('ExtractionCache', extractionCacheSchema);
