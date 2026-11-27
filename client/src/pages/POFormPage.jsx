import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import ChecksPanel from '../components/ChecksPanel.jsx';
import { formatDate, formatInr, paiseToInput } from '../lib/format.js';
import { hasValidGrouping, lineTotalPaise, toPaise } from '../lib/money.js';
import { navigate } from '../lib/router.js';
import { precheckPdf, uploadForExtraction, uploadPdf } from '../lib/pdfUpload.js';
import ExtractionNotice from '../components/ExtractionNotice.jsx';

let keySeq = 0;
const blankLine = () => ({ key: ++keySeq, sku: '', description: '', quantity: '', unitPrice: '', lineTotal: '' });
const blankHeader = { poNumber: '', poDate: '', vendorName: '', documentTotal: '' };

function fromPo(po) {
  return {
    header: {
      poNumber: po.poNumber ?? '',
      poDate: po.poDate ? formatDate(po.poDate) : '',
      vendorName: po.vendorName ?? '',
      documentTotal: paiseToInput(po.documentTotalPaise),
    },
    lines: po.lineItems.map((li) => ({
      key: ++keySeq,
      sku: li.sku ?? '',
      description: li.description ?? '',
      quantity: String(li.quantity),
      unitPrice: paiseToInput(li.unitPricePaise),
      lineTotal: paiseToInput(li.lineTotalPaise),
    })),
  };
}

const isBlankLine = (l) => !l.sku.trim() && !l.description.trim() && !l.quantity.trim() && !l.unitPrice.trim() && !l.lineTotal.trim();

function toPayload(header, lines) {
  return {
    ...header,
    // Only the editable values go to the server; UI-only flags stay here.
    lineItems: lines
      .filter((l) => !isBlankLine(l))
      .map(({ sku, description, quantity, unitPrice, lineTotal }) => ({ sku, description, quantity, unitPrice, lineTotal })),
  };
}

/** Rows read from the PDF -> editable rows. Unreadable cells stay empty (never guessed). */
function linesFromExtraction(items) {
  return items.map((it) => ({
    key: ++keySeq,
    sku: it.sku ?? '',
    description: it.description ?? '',
    quantity: it.quantity == null ? '' : String(it.quantity),
    unitPrice: it.unitPricePaise == null ? '' : paiseToInput(it.unitPricePaise),
    lineTotal: it.lineTotalPaise == null ? '' : paiseToInput(it.lineTotalPaise),
    fromPdf: true,
    edited: false,
    issues: it.issues.map((x) => x.message),
  }));
}

/**
 * Rows that are started but incomplete: quantity and unit price are required for
 * every non-empty row. Nothing is filled in or dropped for the user. The server
 * applies the same rule (poInput.service.js), so this is feedback, not the control.
 * Returns { 'lineItems.<rowIndex>.<field>': message }.
 */
function validateRows(lines) {
  const out = {};
  lines.forEach((l, i) => {
    if (isBlankLine(l)) return;
    const n = i + 1;
    const q = String(l.quantity ?? '').trim();
    const qn = hasValidGrouping(q) ? Number(q.replace(/,/g, '')) : NaN;
    if (!q) out[`lineItems.${i}.quantity`] = `Line ${n}: quantity is missing. Enter it, or delete the row.`;
    else if (!Number.isFinite(qn) || qn <= 0 || Math.abs(qn * 1000 - Math.round(qn * 1000)) > 1e-6) {
      out[`lineItems.${i}.quantity`] = `Line ${n}: quantity "${q}" is not a valid positive number.`;
    }
    const p = String(l.unitPrice ?? '').trim();
    const pp = toPaise(p);
    if (!p) out[`lineItems.${i}.unitPrice`] = `Line ${n}: unit price is missing. Enter it, or delete the row.`;
    else if (pp === null || pp <= 0) out[`lineItems.${i}.unitPrice`] = `Line ${n}: unit price "${p}" is not a valid positive amount.`;
    const t = String(l.lineTotal ?? '').trim();
    if (t && toPaise(t) === null) out[`lineItems.${i}.lineTotal`] = `Line ${n}: line total "${t}" is not a valid amount.`;
  });
  return out;
}

/** Value used for a row in the live sum: the line total as entered, else quantity × unit price. */
function rowTotalPaise(l) {
  const typed = toPaise(l.lineTotal);
  return typed ?? lineTotalPaise(l.quantity, toPaise(l.unitPrice));
}

export default function POFormPage({ id }) {
  const editing = Boolean(id);
  const [loaded, setLoaded] = useState(!editing);
  const [blocked, setBlocked] = useState(null);
  const [header, setHeader] = useState(blankHeader);
  const [lines, setLines] = useState(() => [blankLine()]);
  const [checks, setChecks] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  const [saveError, setSaveError] = useState('');
  const [busy, setBusy] = useState('');
  const [pdf, setPdf] = useState(null); // File chosen in this form, uploaded on save
  const [pdfError, setPdfError] = useState('');
  const [currentPdf, setCurrentPdf] = useState(null); // already attached (edit)
  // New PO from a PDF: { phase: 'idle'|'uploading'|'reading'|'done'|'error', key, fileName, result, error }
  const [intake, setIntake] = useState({ phase: 'idle' });
  const [fromPdf, setFromPdf] = useState(() => new Set()); // header fields filled from the PDF and not edited since
  const checkSeq = useRef(0);

  useEffect(() => {
    if (!editing) return;
    api
      .getPO(id)
      .then((po) => {
        if (!po.permissions.canEdit) {
          setBlocked(po);
          return;
        }
        const f = fromPo(po);
        setCurrentPdf(po.sourceFile);
        setHeader(f.header);
        setLines(f.lines.length ? f.lines : [blankLine()]);
        setLoaded(true);
      })
      .catch((err) => setBlocked({ error: err }));
  }, [editing, id]);

  const payload = useMemo(() => toPayload(header, lines), [header, lines]);

  // Live checks from the server (debounced). The same code runs again on submit.
  useEffect(() => {
    if (!loaded) return;
    const seq = ++checkSeq.current;
    const t = setTimeout(async () => {
      try {
        const result = await api.checkPO({ ...payload, excludeId: id });
        if (seq !== checkSeq.current) return;
        setChecks(result);
        setFieldErrors({});
      } catch (err) {
        if (seq !== checkSeq.current) return;
        if (err.status === 400 && err.body?.fields) {
          setFieldErrors(err.body.fields);
          setChecks(null);
        }
      }
    }, 450);
    return () => clearTimeout(t);
  }, [payload, loaded, id]);

  const rowErrors = useMemo(() => validateRows(lines), [lines]);

  // field -> message, from both input parsing (400) and business checks
  const errors = useMemo(() => {
    const out = { ...fieldErrors };
    // Map indexes of non-blank lines back to row positions in the editor.
    const rowIndex = [];
    lines.forEach((l, i) => !isBlankLine(l) && rowIndex.push(i));
    const remap = (field) => field.replace(/^lineItems\.(\d+)\./, (_, n) => `lineItems.${rowIndex[+n] ?? n}.`);
    for (const e of checks?.errors ?? []) out[remap(e.field)] ??= e.message;
    for (const k of Object.keys(fieldErrors)) {
      const r = remap(k);
      if (r !== k) {
        out[r] = fieldErrors[k];
        delete out[k];
      }
    }
    // Incomplete rows are flagged immediately, before any request is made.
    return { ...out, ...rowErrors };
  }, [checks, fieldErrors, lines, rowErrors]);

  const setH = (k) => (e) => {
    setHeader((h) => ({ ...h, [k]: e.target.value }));
    setFromPdf((s) => (s.has(k) ? new Set([...s].filter((x) => x !== k)) : s));
  };

  async function handleIntakeFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const problem = await precheckPdf(file);
    if (problem) {
      e.target.value = '';
      setIntake({ phase: 'error', error: problem });
      return;
    }
    setIntake({ phase: 'uploading', fileName: file.name });
    try {
      const { key, extraction } = await uploadForExtraction(file);
      // Only values the server read with confidence are filled; nothing else is touched.
      const f = extraction.fields;
      const filled = {};
      if (f.poNumber) filled.poNumber = f.poNumber.value;
      if (f.poDate) filled.poDate = formatDate(f.poDate.value);
      if (f.vendorName) filled.vendorName = f.vendorName.value;
      if (f.documentTotal) filled.documentTotal = paiseToInput(f.documentTotal.value);
      setHeader((h) => ({ ...h, ...filled }));
      setFromPdf(new Set(Object.keys(filled)));
      if (extraction.lineItems?.items?.length) setLines(linesFromExtraction(extraction.lineItems.items));
      setIntake({ phase: 'done', key, fileName: file.name, result: extraction });
    } catch (err) {
      e.target.value = '';
      setIntake({ phase: 'error', error: err.message });
    }
  }
  // Editing quantity or unit price recalculates that row's line total. Values read
  // from the PDF are never changed by themselves: only when the user edits the row.
  const setL = (i, k) => (e) =>
    setLines((ls) =>
      ls.map((l, j) => {
        if (j !== i) return l;
        const next = { ...l, [k]: e.target.value, edited: true };
        if (k === 'quantity' || k === 'unitPrice') {
          const computed = lineTotalPaise(next.quantity, toPaise(next.unitPrice));
          if (computed != null) next.lineTotal = paiseToInput(computed);
        }
        return next;
      }),
    );
  const removeLine = (i) => setLines((ls) => (ls.length === 1 ? [blankLine()] : ls.filter((_, j) => j !== i)));

  async function save(andSubmit) {
    setSaveError('');
    const incomplete = Object.keys(rowErrors).length;
    if (incomplete) {
      // Not even a draft is saved with an incomplete row; nothing is sent.
      setSaveError(
        `Not saved: ${incomplete} line-item value${incomplete > 1 ? 's are' : ' is'} missing or invalid (highlighted). Fill ${
          incomplete > 1 ? 'them' : 'it'
        } in, or delete the row.`,
      );
      return;
    }
    setBusy(andSubmit ? 'submit' : 'save');
    let saved;
    try {
      saved = editing ? await api.updatePO(id, payload) : await api.createPO(payload);
    } catch (err) {
      setBusy('');
      if (err.body?.fields) setFieldErrors(err.body.fields);
      if (err.body?.code === 'DUPLICATE') setFieldErrors((f) => ({ ...f, poNumber: err.message }));
      setSaveError(
        err.status === 0 && !editing
          ? `${err.message} Check My POs before saving again: if the PO is already there, open it instead of creating a duplicate.`
          : err.status === 0
            ? `${err.message} Reload the PO to see what was saved.`
            : err.message,
      );
      return;
    }
    if (pdf || (!editing && intake.key)) {
      setBusy('upload');
      try {
        // A PDF read before saving is attached by its key; the server verifies
        // and extracts it again itself rather than trusting the form.
        if (!editing && intake.key) await api.confirmPdf(saved.id, intake.key, intake.fileName);
        else await uploadPdf(saved.id, pdf);
      } catch (err) {
        setBusy('');
        if (!editing) navigate(`/pos/${saved.id}/edit`);
        setSaveError(`The PO was saved, but the PDF was not attached: ${err.message}`);
        return;
      }
    }
    if (andSubmit) {
      try {
        saved = await api.submitPO(saved.id);
      } catch (err) {
        setBusy('');
        if (!editing) navigate(`/pos/${saved.id}/edit`);
        setSaveError(`Saved as a draft, but not submitted: ${err.message}`);
        return;
      }
    }
    navigate(`/pos/${saved.id}`);
  }

  if (blocked) {
    const err = blocked.error;
    return (
      <div className="notice bad">
        {err
          ? err.status === 404
            ? 'This purchase order does not exist or you do not have access to it.'
            : err.message
          : blocked.status === 'APPROVED'
            ? 'This PO is approved and can no longer be changed.'
            : blocked.permissions.isOwner
              ? `This PO is ${blocked.status.toLowerCase()} and locked until an approver decides it.`
              : 'Only the person who created this PO can edit it.'}{' '}
        <a href={blocked.id ? `#/pos/${blocked.id}` : '#/my'}>Back</a>
      </div>
    );
  }
  if (!loaded) return <p className="muted">Loading…</p>;

  const field = (name, label, props = {}) => (
    <div className={`field ${errors[name] ? 'has-error' : ''}`}>
      <label htmlFor={name}>
        {label} {fromPdf.has(name) && <span className="tag pdf-tag">{intake.result?.method === 'ocr' ? 'from OCR' : 'from PDF'}</span>}
      </label>
      <input id={name} value={header[name]} onChange={setH(name)} aria-invalid={!!errors[name]} {...props} />
      {errors[name] && <p className="field-error">{errors[name]}</p>}
    </div>
  );

  return (
    <>
      <a className="back" href={editing ? `#/pos/${id}` : '#/my'}>
        ← {editing ? 'Back to PO' : 'Back'}
      </a>
      <div className="page-head">
        <div>
          <h1>{editing ? `Edit ${header.poNumber || 'PO'}` : 'New purchase order'}</h1>
          <p className="muted">Problems are highlighted as you type. Drafts can be saved with gaps; submitting needs every check to pass.</p>
        </div>
      </div>

      <form
        className="po-form"
        onSubmit={(e) => {
          e.preventDefault();
          save(false);
        }}
        noValidate
      >
        {!editing && (
          <section className="card intake">
            <h2>Start from the PO PDF (optional)</h2>
            <p className="muted small">Digital PDFs are read automatically. Scans and unreadable files are kept and attached, and you fill in the details by hand.</p>
            <input
              type="file"
              accept="application/pdf,.pdf"
              aria-label="PO PDF"
              disabled={intake.phase === 'uploading'}
              onChange={handleIntakeFile}
            />
            {intake.phase === 'uploading' && <p className="muted small">Uploading and reading {intake.fileName}…</p>}
            {intake.phase === 'error' && <p className="field-error">{intake.error}</p>}
            {intake.phase === 'done' && <ExtractionNotice result={intake.result} fileName={intake.fileName} />}
          </section>
        )}

        <section className="card form-grid">
          {field('poNumber', 'PO number', { placeholder: 'PO-2026-001', autoComplete: 'off' })}
          {field('poDate', 'PO date', { placeholder: 'DD-MM-YYYY', inputMode: 'numeric' })}
          {field('vendorName', 'Vendor name', { placeholder: 'ABC Industries' })}
          {field('documentTotal', 'PO total (₹)', { placeholder: '124500.00', inputMode: 'decimal' })}
        </section>

        <section className="card">
          <h2>Line items</h2>
          <div className="table-wrap">
            <table className="lines-edit">
              <thead>
                <tr>
                  <th>#</th>
                  <th>SKU</th>
                  <th>Description</th>
                  <th className="num">Qty</th>
                  <th className="num">Unit price (₹)</th>
                  <th className="num">Line total (₹)</th>
                  <th aria-label="Remove" />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  const computed = lineTotalPaise(l.quantity, toPaise(l.unitPrice));
                  const cell = (k, props = {}) => {
                    const err = errors[`lineItems.${i}.${k}`];
                    return (
                      <td className={err ? 'has-error' : undefined}>
                        <input value={l[k]} onChange={setL(i, k)} aria-label={`Line ${i + 1} ${k}`} aria-invalid={!!err} title={err} {...props} />
                      </td>
                    );
                  };
                  return (
                    <tr key={l.key} className={l.issues?.length && !l.edited ? 'row-warn' : undefined}>
                      <td className="muted">
                        {i + 1}
                        {l.fromPdf && !l.edited && <span className="tag pdf-tag" title="Read from the PDF">PDF</span>}
                      </td>
                      {cell('sku', { className: 'w-sku' })}
                      {cell('description', { className: 'w-desc' })}
                      {cell('quantity', { className: 'num w-num', inputMode: 'decimal' })}
                      {cell('unitPrice', { className: 'num w-num', inputMode: 'decimal' })}
                      {cell('lineTotal', {
                        className: 'num w-num',
                        inputMode: 'decimal',
                        placeholder: computed != null ? paiseToInput(computed) : '',
                      })}
                      <td>
                        <button type="button" className="icon" onClick={() => removeLine(i)} aria-label={`Remove line ${i + 1}`}>
                          ×
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {lines.some((l) => l.issues?.length && !l.edited) && (
            <ul className="row-issues">
              {lines.flatMap((l, i) =>
                l.issues?.length && !l.edited ? l.issues.map((msg) => <li key={`${l.key}-${msg}`}>Line {i + 1} (from PDF): {msg}</li>) : [],
              )}
            </ul>
          )}
          {Object.entries(errors)
            .filter(([k]) => k.startsWith('lineItems.'))
            .map(([k, msg]) => (
              <p key={k} className="field-error">
                {msg}
              </p>
            ))}
          <div className="lines-foot">
            <button type="button" onClick={() => setLines((ls) => [...ls, blankLine()])}>
              + Add line
            </button>
            <span className="muted">Changing a quantity or unit price recalculates that line total.</span>
          </div>
          <TotalsBox lines={lines} documentTotal={header.documentTotal} />
        </section>

        {editing && (
        <section className="card">
          <h2>Original PDF</h2>
          <div className="field">
            <label htmlFor="pdf">{currentPdf ? `Replace ${currentPdf.fileName}` : 'Attach the PO PDF'} (PDF only, max 5 MB)</label>
            <input
              id="pdf"
              type="file"
              accept="application/pdf,.pdf"
              onChange={async (e) => {
                const f = e.target.files?.[0] ?? null;
                const problem = f ? await precheckPdf(f) : null;
                setPdfError(problem ?? '');
                setPdf(problem ? null : f);
                if (problem) e.target.value = '';
              }}
            />
            {pdfError && <p className="field-error">{pdfError}</p>}
            {pdf && <p className="muted small">Will be uploaded when you save: {pdf.name}</p>}
          </div>
        </section>
        )}

        <ChecksPanel checks={checks} documentTotalPaise={toPaise(header.documentTotal)} />

        {saveError && (
          <p className="notice bad" role="alert">
            {saveError}
          </p>
        )}

        <div className="form-actions">
          <a className="button" href={editing ? `#/pos/${id}` : '#/my'}>
            Cancel
          </a>
          <button type="submit" disabled={!!busy || intake.phase === 'uploading'}>
            {busy === 'save' ? 'Saving…' : busy === 'upload' ? 'Uploading PDF…' : 'Save draft'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!!busy || !checks?.ok || intake.phase === 'uploading'}
            title={checks?.ok ? undefined : 'Fix the problems above first'}
            onClick={() => save(true)}
          >
            {busy === 'submit' ? 'Submitting…' : 'Save and submit'}
          </button>
        </div>
      </form>
    </>
  );
}

// Live comparison of the calculated total with the PO total (₹1 tolerance).
// The server runs the same comparison on every check and again on submit.
function TotalsBox({ lines, documentTotal }) {
  const rows = lines.filter((l) => !isBlankLine(l));
  const calculated = rows.reduce((sum, l) => sum + (rowTotalPaise(l) ?? 0), 0);
  const unknown = rows.filter((l) => rowTotalPaise(l) == null).length;
  const doc = toPaise(documentTotal);
  const diff = doc == null ? null : doc - calculated;
  const mismatch = diff != null && rows.length > 0 && Math.abs(diff) > 100;
  return (
    <dl className={`totals-box ${mismatch ? 'bad' : diff != null && rows.length ? 'ok' : ''}`} aria-live="polite">
      <div>
        <dt>Calculated from {rows.length} line{rows.length === 1 ? '' : 's'}</dt>
        <dd>{formatInr(calculated)}</dd>
      </div>
      <div>
        <dt>PO total</dt>
        <dd>{doc == null ? '—' : formatInr(doc)}</dd>
      </div>
      <div>
        <dt>Difference</dt>
        <dd>{diff == null || !rows.length ? '—' : mismatch ? formatInr(Math.abs(diff)) : 'None (within ₹1)'}</dd>
      </div>
      {mismatch && (
        <p className="totals-note">
          The line items {diff > 0 ? 'add up to less than' : 'add up to more than'} the PO total by {formatInr(Math.abs(diff))}. Submitting is blocked until
          they match. Check the PDF: neither number has been changed automatically.
        </p>
      )}
      {unknown > 0 && <p className="totals-note">{unknown} line{unknown > 1 ? 's have' : ' has'} no quantity or price yet, so the sum is incomplete.</p>}
    </dl>
  );
}
