import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import POTable from '../components/POTable.jsx';

const FILTERS = ['ALL', 'DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED'];
const LABEL = { ALL: 'All', DRAFT: 'Drafts', SUBMITTED: 'Submitted', REJECTED: 'Rejected', APPROVED: 'Approved' };

export default function MyPOsPage() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('ALL');

  useEffect(() => {
    api.listPOs('mine').then(setItems).catch((e) => setError(e.message));
  }, []);

  const counts = useMemo(() => {
    const c = { ALL: items?.length ?? 0 };
    for (const po of items ?? []) c[po.status] = (c[po.status] ?? 0) + 1;
    return c;
  }, [items]);
  const shown = (items ?? []).filter((po) => filter === 'ALL' || po.status === filter);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>My purchase orders</h1>
          <p className="muted">POs you created. You can edit drafts and rejected POs, then submit them for approval.</p>
        </div>
        <a className="button primary" href="#/pos/new">
          New PO
        </a>
      </div>

      {counts.REJECTED > 0 && (
        <p className="notice bad">
          {counts.REJECTED} PO{counts.REJECTED > 1 ? 's were' : ' was'} rejected and need{counts.REJECTED > 1 ? '' : 's'} your fixes.{' '}
          <button type="button" className="linklike" onClick={() => setFilter('REJECTED')}>
            Show
          </button>
        </p>
      )}

      <div className="chips" role="tablist">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            role="tab"
            aria-selected={filter === f}
            className={filter === f ? 'chip active' : 'chip'}
            onClick={() => setFilter(f)}
          >
            {LABEL[f]} <span className="count">{counts[f] ?? 0}</span>
          </button>
        ))}
      </div>

      {error && <p className="notice bad">{error}</p>}
      {items === null && !error ? (
        <p className="muted">Loading…</p>
      ) : (
        <POTable items={shown} empty={filter === 'ALL' ? 'No POs yet. Create your first one.' : 'Nothing here.'} />
      )}
    </>
  );
}
