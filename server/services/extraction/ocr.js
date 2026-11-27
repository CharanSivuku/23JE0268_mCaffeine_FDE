// OCR fallback for scanned POs. Runs only when the text layer is unusable.
//
// Lightweight by design for Vercel:
//  * no page rendering / native canvas: the scan is taken straight from the PDF's
//    embedded page image (unpdf extractImages), converted to grayscale PNG with zlib;
//  * tesseract.js (WebAssembly, no native code), loaded lazily only on this path;
//  * the English LSTM model is bundled (@tesseract.js-data/eng, 2.9 MB), nothing is
//    downloaded at runtime and nothing is written to disk (cacheMethod 'none');
//  * bounded: at most OCR_MAX_PAGES pages, a pixel cap and a time budget.
// Words keep their positions, so the output goes through the SAME layout, readability,
// header and table logic as a digital PDF.
import { createRequire } from 'node:module';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { extractImages, getDocumentProxy } from 'unpdf';
import { logger } from '../../utils/logger.js';
import { buildRows, pagesToText } from './pdfText.js';

const require = createRequire(import.meta.url);

export const OCR_LIMITS = {
  maxPages: Number(process.env.OCR_MAX_PAGES) || 2,
  maxPixels: 6_000_000, // larger scans are downscaled (≈ A4 at 250 dpi)
  timeoutMs: Number(process.env.OCR_TIMEOUT_MS) || 40_000,
  minPageCoverage: 0.6, // the image must cover most of the page to count as a scan
  minConfidence: 70, // mean word confidence (0-100) below this = unreliable
};

export const ocrEnabled = () => process.env.OCR_ENABLED !== 'false';

/**
 * @returns {Promise<{ ok: true, doc, confidence: number, pagesOcred: number, durationMs: number }
 *                 | { ok: false, outcome: 'disabled'|'no_image'|'timeout'|'error', detail?: string, durationMs: number }>}
 */
export async function ocrPdf(bytes) {
  const started = Date.now();
  if (!ocrEnabled()) return { ok: false, outcome: 'disabled', durationMs: 0 };

  let worker;
  let timer;
  try {
    const budget = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('OCR time budget exceeded'), { outcome: 'timeout' })), OCR_LIMITS.timeoutMs);
    });
    const work = (async () => {
      const images = await pageImages(bytes);
      if (!images.length) return { ok: false, outcome: 'no_image' };

      const { createWorker, OEM } = await import('tesseract.js');
      worker = await createWorker('eng', OEM.LSTM_ONLY, {
        langPath: path.dirname(require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz')),
        cacheMethod: 'none',
        gzip: true,
        logger: () => {},
        errorHandler: () => {},
      });
      // PSM 3 (automatic layout). tesseract.js defaults to 6 (single uniform block),
      // which merges table grid lines with right-aligned numbers ("600" -> "ES").
      await worker.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1' });

      const pages = [];
      let confSum = 0;
      let confWeight = 0;
      for (const img of images) {
        const { data } = await worker.recognize(img.png, {}, { blocks: true });
        const words = [];
        for (const block of data.blocks ?? []) {
          for (const para of block.paragraphs) {
            for (const line of para.lines) {
              // One y per OCR line (its baseline), so a row read as separate column
              // blocks still lines up across the table.
              const baseY = line.baseline?.y0 ?? line.bbox.y1;
              for (const w of line.words) {
                const text = w.text.trim();
                if (!text) continue;
                confSum += w.confidence * text.length;
                confWeight += text.length;
                words.push({
                  x: w.bbox.x0 * img.sx,
                  w: (w.bbox.x1 - w.bbox.x0) * img.sx,
                  y: img.pageHeight - baseY * img.sy,
                  str: text,
                });
              }
            }
          }
        }
        pages.push({ rows: buildRows(words, { rowTolerance: 4 }) });
      }
      const doc = { pageCount: pages.length, pages, text: pagesToText(pages) };
      return { ok: true, doc, confidence: confWeight ? Math.round(confSum / confWeight) : 0, pagesOcred: pages.length };
    })();
    const result = await Promise.race([work, budget]);
    return { ...result, durationMs: Date.now() - started };
  } catch (err) {
    const outcome = err.outcome ?? 'error';
    logger.warn('OCR failed', { outcome, error: err.message });
    return { ok: false, outcome, detail: err.message, durationMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
    if (worker) await worker.terminate().catch(() => {});
  }
}

/** The dominant image on each of the first pages, as grayscale PNG + PDF scale factors. */
async function pageImages(bytes) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const out = [];
  try {
    const n = Math.min(pdf.numPages, OCR_LIMITS.maxPages);
    for (let p = 1; p <= n; p++) {
      const page = await pdf.getPage(p);
      const { width: pageWidth, height: pageHeight } = page.getViewport({ scale: 1 });
      const imgs = await extractImages(new Uint8Array(bytes), p);
      const big = imgs.sort((a, b) => b.width * b.height - a.width * a.height)[0];
      if (!big) continue;
      // A scan fills the page; a logo or stamp does not.
      const aspectPage = pageWidth / pageHeight;
      const aspectImg = big.width / big.height;
      if (Math.abs(aspectImg - aspectPage) / aspectPage > 1 - OCR_LIMITS.minPageCoverage) continue;
      const gray = toGray(big);
      const scaled = downscale(gray, big.width, big.height);
      out.push({
        png: encodePng(scaled.data, scaled.width, scaled.height),
        sx: pageWidth / scaled.width,
        sy: pageHeight / scaled.height,
        pageHeight,
      });
    }
  } finally {
    await (typeof pdf.destroy === 'function' ? pdf.destroy() : pdf.cleanup?.());
  }
  return out;
}

function toGray({ data, width, height }) {
  const channels = Math.round(data.length / (width * height));
  if (channels === 1) return Uint8Array.from(data);
  const g = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < g.length; i++, j += channels) {
    g[i] = channels >= 3 ? (data[j] * 299 + data[j + 1] * 587 + data[j + 2] * 114) / 1000 : data[j];
  }
  return g;
}

function downscale(gray, width, height) {
  const factor = Math.ceil(Math.sqrt((width * height) / OCR_LIMITS.maxPixels));
  if (factor <= 1) return { data: gray, width, height };
  const w = Math.floor(width / factor);
  const h = Math.floor(height / factor);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = 0; dy < factor; dy++) for (let dx = 0; dx < factor; dx++) sum += gray[(y * factor + dy) * width + x * factor + dx];
      out[y * w + x] = sum / (factor * factor);
    }
  }
  return { data: out, width: w, height: h };
}

// Minimal 8-bit grayscale PNG encoder (zlib only, no image library).
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(gray, width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter: none
    Buffer.from(gray.buffer, gray.byteOffset + y * width, width).copy(raw, y * (width + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
