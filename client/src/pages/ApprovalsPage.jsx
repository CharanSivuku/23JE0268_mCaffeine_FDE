import { useEffect, useState } from 'react';
import { api } from '../api.js';
import POTable from '../components/POTable.jsx';

export default function ApprovalsPage({ user }) {
  const [tab, setTab] = useState('pending');
  const [data, setData] = useState({ pending: null, all: null });
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([api.listPOs('pending'), api.listPOs('all')])
      .then(([pending, all]) => setData({ pending, all }))
      .catch((e) => setError(e.message));
  }, []);

  const items = data[tab];
  const pendingForMe = data.pending?.filter((p) => p.permissions.canApprove).length ?? 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Approvals</h1>
          <p className="muted">
            Submitted POs from every creator, oldest first.
            {user.isCreator && ' POs you created are listed too, but another approver must decide them.'}
          </p>
        </div>
      </div>

      <div className="chips" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'pending'} className={tab === 'pending' ? 'chip active' : 'chip'} onClick={() => setTab('pending')}>
          Waiting for a decision <span className="count">{pendingForMe}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'chip active' : 'chip'} onClick={() => setTab('all')}>
          All POs <span className="count">{data.all?.length ?? 0}</span>
        </button>
      </div>

      {error && <p className="notice bad">{error}</p>}
      {items === null && !error ? (
        <p className="muted">Loading…</p>
      ) : (
        items && (
          <POTable
            items={items}
            showCreator
            dateColumn={tab === 'pending' ? 'submittedAt' : 'updatedAt'}
            empty={tab === 'pending' ? 'Nothing is waiting for approval.' : 'No POs yet.'}
          />
        )
      )}
    </>
  );
}
