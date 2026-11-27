import { useRef, useState } from 'react';
import { formatDateTime } from '../lib/format.js';
import { openPdf, precheckPdf, uploadPdf } from '../lib/pdfUpload.js';

const size = (b) => (b == null ? '' : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Original PDF on the details page: open it (anyone who can view), attach/replace (creator while editable). */
export default function PdfPanel({ po, onChanged }) {
  const input = useRef(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const canReplace = po.permissions.canEdit;
  const file = po.sourceFile;

  async function handleOpen() {
    setError('');
    setBusy('open');
    try {
      await openPdf(po.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function handleFile(e) {
    const chosen = e.target.files?.[0];
    e.target.value = '';
    if (!chosen) return;
    setError('');
    const problem = await precheckPdf(chosen);
    if (problem) return setError(problem);
    setBusy('upload');
    try {
      await uploadPdf(po.id, chosen);
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="card pdf-panel">
      <div className="pdf-row">
        <div>
          <h2>Original PDF</h2>
          {file ? (
            <p className="muted small">
              {file.fileName} · {size(file.sizeBytes)} · uploaded {formatDateTime(file.uploadedAt)}
              {po.replacedFileCount > 0 && ` · ${po.replacedFileCount} earlier version${po.replacedFileCount > 1 ? 's' : ''} kept`}
            </p>
          ) : (
            <p className="muted small">No PDF attached{canReplace ? ' yet.' : '.'}</p>
          )}
        </div>
        <div className="actions">
          {file && (
            <button type="button" onClick={handleOpen} disabled={!!busy}>
              {busy === 'open' ? 'Opening…' : 'Open original PDF'}
            </button>
          )}
          {canReplace && (
            <>
              <button type="button" onClick={() => input.current?.click()} disabled={!!busy}>
                {busy === 'upload' ? 'Uploading…' : file ? 'Replace PDF' : 'Attach PDF'}
              </button>
              <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={handleFile} />
            </>
          )}
        </div>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
