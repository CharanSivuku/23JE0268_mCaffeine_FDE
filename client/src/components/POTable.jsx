import { formatDate, formatDateTime, formatInr } from '../lib/format.js';
import StatusBadge from './StatusBadge.jsx';

export default function POTable({ items, showCreator = false, dateColumn = 'updatedAt', empty }) {
  if (!items.length) return <p className="empty">{empty}</p>;
  return (
    <div className="table-wrap">
      <table className="po-table">
        <thead>
          <tr>
            <th>PO number</th>
            <th>Vendor</th>
            <th>PO date</th>
            <th className="num">Total</th>
            {showCreator && <th>Created by</th>}
            <th>Status</th>
            <th>{dateColumn === 'submittedAt' ? 'Submitted' : 'Last updated'}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((po) => (
            <tr key={po.id} onClick={() => (window.location.hash = `/pos/${po.id}`)}>
              <td>
                <a href={`#/pos/${po.id}`} onClick={(e) => e.stopPropagation()}>
                  {po.poNumber}
                </a>
              </td>
              <td>{po.vendorName ?? <span className="muted">—</span>}</td>
              <td>{formatDate(po.poDate)}</td>
              <td className="num">{formatInr(po.documentTotalPaise)}</td>
              {showCreator && (
                <td>
                  {po.createdBy?.displayName}
                  {po.permissions.isOwner && <span className="tag">You</span>}
                </td>
              )}
              <td>
                <StatusBadge status={po.status} />
              </td>
              <td className="muted">{formatDateTime(po[dateColumn])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
