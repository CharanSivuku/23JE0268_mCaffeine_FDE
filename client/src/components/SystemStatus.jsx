import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';

export default function SystemStatus({ compact = false }) {
  const [state, setState] = useState({ kind: 'loading' });

  const check = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const health = await api.health();
      setState({ kind: health.httpStatus === 200 ? 'ok' : 'down', health });
    } catch {
      setState({ kind: 'error' });
    }
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  const { kind, health } = state;
  const dbLabel = { loading: 'Checking…', ok: 'Connected', down: 'Unavailable', error: 'Unreachable' }[kind];
  const tone = kind === 'ok' ? 'ok' : kind === 'loading' ? 'wait' : 'bad';

  if (compact) {
    return (
      <p className="status-line">
        <span className={`dot ${tone}`} aria-hidden="true" /> System {kind === 'ok' ? 'operational' : dbLabel.toLowerCase()}
      </p>
    );
  }

  return (
    <section className="card" aria-live="polite">
      <div className="card-head">
        <h2>System status</h2>
        <button type="button" onClick={check} disabled={kind === 'loading'}>
          Recheck
        </button>
      </div>
      <ul className="status-list">
        <li>
          <span>API</span>
          <span className={`pill ${kind === 'error' ? 'bad' : kind === 'loading' ? 'wait' : 'ok'}`}>
            {kind === 'error' ? 'Unreachable' : kind === 'loading' ? 'Checking…' : `HTTP ${health.httpStatus}`}
          </span>
        </li>
        <li>
          <span>Database</span>
          <span className={`pill ${tone}`}>{dbLabel}</span>
        </li>
      </ul>
      {kind === 'ok' && (
        <p className="meta">
          MongoDB ping {health.database.latencyMs} ms · {new Date(health.timestamp).toLocaleTimeString()}
        </p>
      )}
    </section>
  );
}
