import { useCallback, useEffect, useState } from 'react';
import { fetchHealth } from './api.js';

const STATUS_LABEL = {
  loading: 'Checking…',
  ok: 'Connected',
  down: 'Unavailable',
  error: 'Unreachable',
};

export default function App() {
  const [state, setState] = useState({ kind: 'loading' });

  const check = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const health = await fetchHealth();
      setState({ kind: health.httpStatus === 200 ? 'ok' : 'down', health });
    } catch (err) {
      setState({ kind: 'error', message: err.message });
    }
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  const { kind, health } = state;

  return (
    <main className="page">
      <header className="hero">
        <p className="eyebrow">PEP Brands · FDE assignment</p>
        <h1>Document Intake</h1>
        <p className="lede">
          Initial deployment of the frontend, API and database wiring. Document processing
          features are built on top of this foundation in the next steps.
        </p>
      </header>

      <section className="card" aria-live="polite">
        <div className="card-head">
          <h2>System status</h2>
          <button type="button" onClick={check} disabled={kind === 'loading'}>
            Recheck
          </button>
        </div>
        <ul className="status-list">
          <li>
            <span>Frontend</span>
            <span className="pill ok">Served</span>
          </li>
          <li>
            <span>API</span>
            <span className={`pill ${kind === 'error' ? 'bad' : kind === 'loading' ? 'wait' : 'ok'}`}>
              {kind === 'error' ? 'Unreachable' : kind === 'loading' ? 'Checking…' : `HTTP ${health.httpStatus}`}
            </span>
          </li>
          <li>
            <span>Database</span>
            <span className={`pill ${kind === 'ok' ? 'ok' : kind === 'loading' ? 'wait' : 'bad'}`}>
              {STATUS_LABEL[kind]}
            </span>
          </li>
        </ul>
        {kind === 'ok' && (
          <p className="meta">
            MongoDB ping {health.database.latencyMs} ms · db “{health.database.name}” · {new Date(health.timestamp).toLocaleTimeString()}
          </p>
        )}
      </section>
    </main>
  );
}
