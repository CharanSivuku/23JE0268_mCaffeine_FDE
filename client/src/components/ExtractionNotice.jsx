import { formatDate, formatInr } from '../lib/format.js';

const LABEL = { poNumber: 'PO number', poDate: 'PO date', vendorName: 'Vendor', documentTotal: 'PO total' };
const show = (k, v) => (k === 'poDate' ? formatDate(v.value) : k === 'documentTotal' ? formatInr(v.value) : v.value);

/** Result of reading a PDF in the form: what was filled, what is missing, or why it can't be read. */
export default function ExtractionNotice({ result, fileName }) {
  if (result.status === 'unreadable') {
    return (
      <div className="notice warn">
        <strong>{fileName} can't be read automatically.</strong> {result.message} The PDF will still be attached to the PO.
      </div>
    );
  }
  const entries = Object.entries(result.fields);
  return (
    <div className={`notice ${result.status === 'extracted' ? 'ok' : 'warn'}`}>
      <strong>Read from the PDF text layer:</strong> {result.message}
      <ul className="extracted-list">
        {entries.map(([k, v]) => (
          <li key={k}>
            {LABEL[k]}: <strong>{show(k, v)}</strong>
            {v.raw && String(v.raw) !== String(show(k, v)) && <span className="muted"> (printed as “{v.raw}”)</span>}
          </li>
        ))}
      </ul>
      <p className="small">
        {result.lineItems?.items?.length
          ? `Line items: ${result.lineItems.items.length} row${result.lineItems.items.length > 1 ? 's' : ''} read${
              result.lineItems.status === 'partial' ? ', some cells could not be read and are left empty (highlighted below)' : ''
            }.`
          : 'Line items: no table could be read. Add the rows by hand.'}
      </p>
      {[...result.warnings, ...(result.lineItems?.warnings ?? [])].map((w) => (
        <p key={w} className="small">
          {w}
        </p>
      ))}
    </div>
  );
}
