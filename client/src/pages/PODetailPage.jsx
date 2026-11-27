import { useEffect, useState } from 'react';
import { api } from '../api.js';
import ChecksPanel from '../components/ChecksPanel.jsx';
import HistoryTimeline from '../components/HistoryTimeline.jsx';
import PdfPanel from '../components/PdfPanel.jsx';
import ExtractionSummary from '../components/ExtractionSummary.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { formatDate, formatDateTime, formatInr, formatQty } from '../lib/format.js';

export default function PODetailPage({ id, user }) {
  const [po, setPo] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState('');
  // Which decision box is open: null | 'approve' | 'reject'
  const [deciding, setDeciding] = useState(null);
  const [reason, setReason] = useState('');
  const [remark, setRemark] = useState('');

  useEffect(() => {
    api.getPO(id).then(setPo).catch(setLoadError);
  }, [id]);

  async function act(name, fn) {
    setBusy(name);
    setActionError(null);
    try {
      setPo(await fn());
      setDeciding(null);
      setReason('');
      setRemark('');
    } catch (err) {
      setActionError(err);
      // 409: someone acted first. 0 / 5xx: we don't know whether the action
      // landed. Either way, reload so the page shows what the server really has.
      if (err.status === 409 || err.status === 0 || err.status >= 500) {
        const before = po?.status;
        api
          .getPO(id)
          .then((fresh) => {
            setPo(fresh);
            if (fresh.status !== before) setDeciding(null);
            // Submit/approve/reject only change the status, so the fresh status
            // tells us whether a request with a lost response actually landed.
            if (err.status === 0 || err.status >= 500) {
              setActionError(
                new Error(
                  fresh.status !== before
                    ? `The connection dropped, but the server did save the action: this PO is now ${fresh.status}.`
                    : 'The connection dropped and the action was not saved. Please try again.',
                ),
              );
            }
          })
          .catch(() => {});
      }
    } finally {
      setBusy('');
    }
  }

  if (loadError) {
    return (
      <div className="notice bad">
        {loadError.status === 404 ? 'This purchase order does not exist or you do not have access to it.' : loadError.message}{' '}
        <a href={user.isCreator ? '#/my' : '#/approvals'}>Back</a>
      </div>
    );
  }
  if (!po) return <p className="muted">Loading…</p>;

  const p = po.permissions;
  const approvalRemark = po.status === 'APPROVED' ? po.history.findLast((h) => h.action === 'APPROVE')?.remark : null;
  const back = user.isApprover && !p.isOwner ? '#/approvals' : '#/my';

  return (
    <>
      <a className="back" href={back}>
        ← Back
      </a>
      <div className="page-head">
        <div>
          <h1 className="po-title">
            {po.poNumber} <StatusBadge status={po.status} />
          </h1>
          <p className="muted">
            Created by {po.createdBy?.displayName} ({po.createdBy?.username}) on {formatDateTime(po.createdAt)}
          </p>
        </div>
        <div className="actions">
          {p.canEdit && (
            <a className="button" href={`#/pos/${po.id}/edit`}>
              Edit
            </a>
          )}
          {p.canSubmit && (
            <button
              type="button"
              className="primary"
              disabled={!!busy || !po.checks.ok}
              title={po.checks.ok ? undefined : 'Fix the problems listed below first'}
              onClick={() => act('submit', () => api.submitPO(po.id))}
            >
              {busy === 'submit' ? 'Submitting…' : po.status === 'REJECTED' ? 'Resubmit for approval' : 'Submit for approval'}
            </button>
          )}
          {p.canReject && !deciding && (
            <button type="button" className="danger" disabled={!!busy} onClick={() => setDeciding('reject')}>
              Reject
            </button>
          )}
          {p.canApprove && !deciding && (
            <button type="button" className="approve" disabled={!!busy} onClick={() => setDeciding('approve')}>
              Approve
            </button>
          )}
        </div>
      </div>

      {p.selfApprovalBlocked && (
        <p className="notice info">You created this PO, so another approver has to approve or reject it.</p>
      )}
      {po.status === 'SUBMITTED' && p.isOwner && !p.selfApprovalBlocked && (
        <p className="notice info">Waiting for an approver. The PO is locked until it is decided.</p>
      )}
      {po.status === 'APPROVED' && (
        <div className="notice ok">
          Approved by {po.decidedBy?.displayName ?? 'an approver'} on {formatDateTime(po.decidedAt)}. Approved POs are final and
          cannot be changed.
          {approvalRemark && <p className="reason">Remark: {approvalRemark}</p>}
        </div>
      )}
      {po.status === 'REJECTED' && (
        <div className="notice bad">
          <strong>Rejected</strong> by {po.decidedBy?.displayName ?? 'an approver'} on {formatDateTime(po.decidedAt)}
          <p className="reason">Reason: {po.rejectionReason}</p>
          {p.canEdit && <p className="small">Fix the PO and resubmit it. It keeps the same PO number and history.</p>}
        </div>
      )}

      {deciding === 'approve' && p.canApprove && (
        <form
          className="decision-box approve-box"
          onSubmit={(e) => {
            e.preventDefault();
            act('approve', () => api.approvePO(po.id, remark.trim() || undefined));
          }}
        >
          <label htmlFor="remark">Remark (optional, saved in the history)</label>
          <textarea id="remark" rows={2} value={remark} maxLength={1000} onChange={(e) => setRemark(e.target.value)} autoFocus />
          <div className="actions">
            <button type="button" onClick={() => setDeciding(null)} disabled={!!busy}>
              Cancel
            </button>
            <button type="submit" className="approve" disabled={!!busy}>
              {busy === 'approve' ? 'Approving…' : `Approve ${formatInr(po.documentTotalPaise)}`}
            </button>
          </div>
        </form>
      )}

      {deciding === 'reject' && p.canReject && (
        <form
          className="decision-box reject-box"
          onSubmit={(e) => {
            e.preventDefault();
            act('reject', () => api.rejectPO(po.id, reason));
          }}
        >
          <label htmlFor="reason">Reason for rejection (required; the creator will see this)</label>
          <textarea id="reason" rows={3} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} autoFocus />
          <div className="actions">
            <button type="button" onClick={() => setDeciding(null)} disabled={!!busy}>
              Cancel
            </button>
            <button type="submit" className="danger" disabled={!!busy || !reason.trim()}>
              {busy === 'reject' ? 'Rejecting…' : 'Reject PO'}
            </button>
          </div>
        </form>
      )}

      {actionError && (
        <p className="notice bad" role="alert">
          {actionError.message}
        </p>
      )}

      <div className="detail-grid">
        <div className="detail-main">
          <section className="card">
            <dl className="fields">
              <div>
                <dt>PO number</dt>
                <dd>{po.poNumber}</dd>
              </div>
              <div>
                <dt>PO date</dt>
                <dd>{formatDate(po.poDate)}</dd>
              </div>
              <div>
                <dt>Vendor</dt>
                <dd>{po.vendorName ?? '—'}</dd>
              </div>
              <div>
                <dt>PO total</dt>
                <dd className="strong">{formatInr(po.documentTotalPaise)}</dd>
              </div>
            </dl>
          </section>

          <PdfPanel po={po} onChanged={() => api.getPO(po.id).then(setPo)} />
          {po.extraction && <ExtractionSummary extraction={po.extraction} />}

          <section className="card">
            <h2>Line items ({po.lineItems.length})</h2>
            {po.lineItems.length ? (
              <div className="table-wrap">
                <table className="lines-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>SKU</th>
                      <th>Description</th>
                      <th className="num">Qty</th>
                      <th className="num">Unit price</th>
                      <th className="num">Line total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {po.lineItems.map((li, i) => {
                      const bad = po.checks.errors.some((e) => e.field.startsWith(`lineItems.${i}.`));
                      return (
                        <tr key={li.id} className={bad ? 'row-bad' : undefined}>
                          <td>{li.lineNo}</td>
                          <td>{li.sku ?? '—'}</td>
                          <td>{li.description ?? '—'}</td>
                          <td className="num">{formatQty(li.quantity)}</td>
                          <td className="num">{formatInr(li.unitPricePaise)}</td>
                          <td className="num">{formatInr(li.lineTotalPaise)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={5}>Sum of line items</td>
                      <td className="num">{formatInr(po.checks.calculatedTotalPaise)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : (
              <p className="muted">No line items.</p>
            )}
          </section>

          {(p.isOwner || !po.checks.ok) && <ChecksPanel checks={po.checks} documentTotalPaise={po.documentTotalPaise} />}
        </div>

        <aside className="card">
          <h2>History</h2>
          <HistoryTimeline history={po.history} />
        </aside>
      </div>
    </>
  );
}
