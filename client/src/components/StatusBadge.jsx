const TONE = { DRAFT: 'wait', SUBMITTED: 'info', APPROVED: 'ok', REJECTED: 'bad' };
const LABEL = { DRAFT: 'Draft', SUBMITTED: 'Submitted', APPROVED: 'Approved', REJECTED: 'Rejected' };

export default function StatusBadge({ status }) {
  return <span className={`pill ${TONE[status] ?? 'wait'}`}>{LABEL[status] ?? status}</span>;
}
