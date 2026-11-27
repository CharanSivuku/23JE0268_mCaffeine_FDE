import { formatInr } from '../lib/format.js';

/** Shows the server's check results: errors block submit, warnings don't. */
export default function ChecksPanel({ checks, documentTotalPaise, title = 'Checks' }) {
  if (!checks) return null;
  const { ok, errors, warnings, calculatedTotalPaise, totalsMatch, lineItemsChecked } = checks;
  return (
    <section className={`checks ${ok ? 'ok' : 'bad'}`} aria-live="polite">
      <h3>
        {title}: {ok ? 'all passed' : `${errors.length} problem${errors.length === 1 ? '' : 's'} to fix before submitting`}
      </h3>
      <ul>
        {/* A mismatch is already listed as an error below, so only the good/neutral cases get a summary line. */}
        {totalsMatch !== false && (
          <li className={lineItemsChecked ? (totalsMatch ? 'ok' : 'warn') : 'warn'}>
            {lineItemsChecked
              ? `Line items add up to ${formatInr(calculatedTotalPaise)}${
                  totalsMatch ? ` and match the PO total of ${formatInr(documentTotalPaise)}` : ''
                }`
              : 'Line items not checked: this PO has no line items.'}
          </li>
        )}
        {errors.map((e, i) => (
          <li key={`${e.field}-${i}`} className="bad">
            {e.message}
          </li>
        ))}
        {warnings
          .filter((w) => !/not checked/i.test(w))
          .map((w) => (
            <li key={w} className="warn">
              {w}
            </li>
          ))}
      </ul>
    </section>
  );
}
