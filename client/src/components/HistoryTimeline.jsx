import { formatDateTime } from '../lib/format.js';

const TEXT = {
  CREATE: 'created the PO',
  SUBMIT: 'submitted for approval',
  RESUBMIT: 'resubmitted after changes',
  APPROVE: 'approved',
  REJECT: 'rejected',
  ATTACH_PDF: 'uploaded the PDF',
};
const TONE = { ATTACH_PDF: 'wait', CREATE: 'wait', SUBMIT: 'info', RESUBMIT: 'info', APPROVE: 'ok', REJECT: 'bad' };

/** Append-only action history, oldest first. Read-only: there is no edit or delete. */
export default function HistoryTimeline({ history }) {
  if (!history.length) return <p className="muted">No actions recorded yet.</p>;
  return (
    <ol className="timeline">
      {history.map((h) => (
        <li key={h.id} className={TONE[h.action]}>
          <span className="tl-dot" aria-hidden="true" />
          <div>
            <p>
              <strong>{h.actor.username}</strong> {TEXT[h.action] ?? h.action}
              {h.fromStatus && h.fromStatus !== h.toStatus && (
                <span className="muted">
                  {' '}
                  · {h.fromStatus} → {h.toStatus}
                </span>
              )}
            </p>
            {h.remark && <p className="tl-remark">“{h.remark}”</p>}
            <p className="muted small">{formatDateTime(h.at)}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
