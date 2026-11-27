import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import ChecksPanel from '../components/ChecksPanel.jsx';
import { formatDate, formatInr, paiseToInput } from '../lib/format.js';
import { lineTotalPaise, toPaise } from '../lib/money.js';
import { navigate } from '../lib/router.js';
import { precheckPdf, uploadPdf } from '../lib/pdfUpload.js';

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
    lineItems: lines.filter((l) => !isBlankLine(l)).map(({ key, ...rest }) => rest),
  };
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
    return out;
  }, [checks, fieldErrors, lines]);

  const setH = (k) => (e) => setHeader((h) => ({ ...h, [k]: e.target.value }));
  const setL = (i, k) => (e) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: e.target.value } : l)));
  const removeLine = (i) => setLines((ls) => (ls.length === 1 ? [blankLine()] : ls.filter((_, j) => j !== i)));

  async function save(andSubmit) {
    setBusy(andSubmit ? 'submit' : 'save');
    setSaveError('');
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
    if (pdf) {
      setBusy('upload');
      try {
        await uploadPdf(saved.id, pdf);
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
      <label htmlFor={name}>{label}</label>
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
                    <tr key={l.key}>
                      <td className="muted">{i + 1}</td>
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
            <span className="muted">
              Leave a line total empty to use quantity × unit price. Sum: <strong>{formatInr(checks?.calculatedTotalPaise ?? 0)}</strong>
            </span>
          </div>
        </section>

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
          <button type="submit" disabled={!!busy}>
            {busy === 'save' ? 'Saving…' : busy === 'upload' ? 'Uploading PDF…' : 'Save draft'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!!busy || !checks?.ok}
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
