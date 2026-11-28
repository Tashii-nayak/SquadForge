import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { sendToNative, isNative } from '../lib/native';
import { useLoad } from '../lib/useLoad';
import type { TeamSummary } from '../types';
import { Chip, DomainChip, Empty, ErrorNote, PageHeader, Spinner } from '../components/ui';
import { Icon } from '../components/icons';

export function TeamsPage() {
  const { data, error, loading, reload } = useLoad<{ items: TeamSummary[] }>('/teams/mine');
  const [actionError, setActionError] = useState<string | null>(null);
  const [code, setCode] = useState('');

  useEffect(() => {
    if (data) sendToNative({ type: 'CACHE_PUT', key: 'teams', data: data.items });
  }, [data]);

  async function respond(teamId: string, accept: boolean) {
    setActionError(null);
    try {
      await api(`/teams/${teamId}/invite/respond`, { body: { accept } });
      reload();
    } catch (err) {
      setActionError(errorMessage(err));
    }
  }

  const items = data?.items ?? [];
  const invites = items.filter((t) => t.status === 'invited');
  const rest = items.filter((t) => t.status !== 'invited');

  return (
    <>
      <PageHeader
        title="My teams"
        subtitle="Teams you lead or belong to, plus invites waiting for your answer."
        action={isNative ? <button className="btn btn-primary" onClick={() => sendToNative({ type: 'OPEN_SCANNER' })}><Icon name="qr" /> Scan team QR</button> : undefined}
      />
      {error && <ErrorNote message={error} onRetry={reload} />}
      {actionError && <ErrorNote message={actionError} />}
      {loading && !data ? <Spinner label="Loading teams" /> : (
        <div className="stack-lg">
          {invites.length > 0 && (
            <section className="stack">
              <h2>Invites</h2>
              {invites.map((t) => (
                <div key={t.teamId} className="card spread">
                  <div>
                    <Link to={`/projects/${t.projectId}`}><strong>{t.title}</strong></Link>
                    <div className="muted small">Invited as {t.role}</div>
                  </div>
                  <div className="row">
                    <button className="btn btn-small btn-primary" onClick={() => respond(t.teamId, true)}>Accept</button>
                    <button className="btn btn-small" onClick={() => respond(t.teamId, false)}>Decline</button>
                  </div>
                </div>
              ))}
            </section>
          )}
          <section className="stack">
            {invites.length > 0 && <h2>Teams</h2>}
            {rest.length === 0 && <Empty title="You are not on a team yet">Browse projects, scan a team QR code, or ask the concierge to build one.</Empty>}
            {rest.map((t) => (
              <Link key={t.teamId} to={`/projects/${t.projectId}`} className="card card-link">
                <div className="spread">
                  <div>
                    <strong>{t.title}</strong>
                    <div className="row-wrap" style={{ marginTop: 6 }}>
                      <DomainChip domain={t.domain} />
                      <Chip>{t.memberCount}/{t.teamSize} members</Chip>
                      {t.status === 'requested' && <Chip tone="warn">Request pending</Chip>}
                      {t.isOwner && t.pendingRequests > 0 && <Chip tone="warn">{t.pendingRequests} request{t.pendingRequests === 1 ? '' : 's'} to review</Chip>}
                    </div>
                  </div>
                  <Chip tone={t.isOwner ? 'accent' : 'default'}>{t.role}</Chip>
                </div>
              </Link>
            ))}
          </section>
          <section className="card stack" style={{ maxWidth: 420 }}>
            <h2>Have a team code?</h2>
            <div className="row">
              <input className="input" placeholder="8-letter code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={12} aria-label="Team code" />
              <Link className="btn" to={code.trim().length >= 6 ? `/join/${code.trim()}` : '#'} aria-disabled={code.trim().length < 6}>Join</Link>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
