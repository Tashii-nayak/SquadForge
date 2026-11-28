import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { API_BASE, api, errorMessage, getToken } from '../lib/api';
import { isNative } from '../lib/native';
import { joinUrl } from '../lib/bridge';
import { useLoad } from '../lib/useLoad';
import type { ProjectDetail } from '../types';
import { Avatar, Chip, DomainChip, ErrorNote, PageHeader, Spinner } from '../components/ui';
import { Icon } from '../components/icons';

/** The calendar file needs the Authorization header, so it is fetched and then saved from memory. */
async function downloadKickoff(teamId: string) {
  const res = await fetch(`${API_BASE}/teams/${teamId}/kickoff.ics`, { headers: { authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new Error('Could not download the calendar invite');
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'kickoff.ics';
  link.click();
  URL.revokeObjectURL(url);
}

/** Keyed by id, so moving from one project to another starts from a clean state. */
export function ProjectPage() {
  const { id } = useParams();
  return <ProjectView key={id} id={id!} />;
}

function ProjectView({ id }: { id: string }) {
  const { data: project, error, loading, reload } = useLoad<ProjectDetail>(`/projects/${id}`);
  const [role, setRole] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(run: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setActionError(null);
    try {
      await run();
      if (done) setNotice(done);
      reload();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (loading && !project) return <Spinner label="Loading project" />;
  if (error || !project) return <ErrorNote message={error ?? 'Project not found'} onRetry={reload} />;

  const active = project.members.filter((m) => m.status === 'active');
  const requested = project.members.filter((m) => m.status === 'requested');
  const invited = project.members.filter((m) => m.status === 'invited');
  const openRoles = project.roles.filter((r) => !r.filled);

  return (
    <>
      <PageHeader
        title={project.title}
        subtitle={`Started by ${project.owner.name}`}
        action={project.isOwner && project.status === 'open' ? (
          <Link className="btn btn-primary" to={`/concierge?projectId=${project.id}`}><Icon name="spark" /> Find teammates with AI</Link>
        ) : undefined}
      />
      <div className="two-col">
        <div className="stack-lg">
          <section className="card stack">
            <div className="row-wrap">
              <DomainChip domain={project.domain} />
              <Chip tone={project.status === 'open' ? 'good' : 'warn'}>{project.status === 'open' ? 'Open' : project.status === 'full' ? 'Team full' : 'Closed'}</Chip>
              <Chip>{project.memberCount}/{project.teamSize} members</Chip>
            </div>
            <p>{project.description || 'No description yet.'}</p>
          </section>

          <section className="card stack">
            <h2>Roles</h2>
            {project.roles.length === 0 && <p className="muted">No specific roles listed.</p>}
            {project.roles.map((r) => (
              <div key={r.id} className="spread">
                <div>
                  <strong>{r.role}</strong>
                  <div className="row-wrap" style={{ marginTop: 6 }}>{r.skills.map((s) => <Chip key={s}>{s}</Chip>)}</div>
                </div>
                <Chip tone={r.filled ? 'good' : 'warn'}>{r.filled ? 'Filled' : 'Open'}</Chip>
              </div>
            ))}
            {project.isOwner && openRoles.length > 0 && (
              <div className="note note-info">
                <span>Team gap: you still need {openRoles.map((r) => r.role).join(', ')}.</span>
              </div>
            )}
          </section>

          <section className="card">
            <h2 style={{ marginBottom: 6 }}>Team</h2>
            {active.map((m) => (
              <div key={m.userId} className="member">
                <Avatar name={m.name} />
                <div className="grow"><strong>{m.name}</strong><div className="muted small">{m.headline}</div></div>
                <Chip tone={m.role === 'Owner' ? 'accent' : 'default'}>{m.role}</Chip>
              </div>
            ))}
            {project.isOwner && requested.map((m) => (
              <div key={m.userId} className="member">
                <Avatar name={m.name} />
                <div className="grow"><strong>{m.name}</strong><div className="muted small">Wants to join as {m.role}</div></div>
                <button className="btn btn-small btn-primary" disabled={busy}
                  onClick={() => act(() => api(`/teams/${project.teamId}/members/${m.userId}/decision`, { body: { approve: true } }))}>Approve</button>
                <button className="btn btn-small" disabled={busy}
                  onClick={() => act(() => api(`/teams/${project.teamId}/members/${m.userId}/decision`, { body: { approve: false } }))}>Decline</button>
              </div>
            ))}
            {project.isOwner && invited.map((m) => (
              <div key={m.userId} className="member">
                <Avatar name={m.name} />
                <div className="grow"><strong>{m.name}</strong><div className="muted small">Invited as {m.role}</div></div>
                <Chip tone="warn">Waiting for reply</Chip>
              </div>
            ))}
          </section>
        </div>

        <aside className="stack-lg">
          {actionError && <ErrorNote message={actionError} />}
          {notice && <div className="note note-good">{notice}</div>}

          {project.joinCode && (
            <section className="card qr-box">
              <div className="label">Join this team</div>
              <QRCodeSVG value={joinUrl(window.location.origin, project.joinCode)} size={160} marginSize={0} />
              <span className="join-code">{project.joinCode}</span>
              <p className="muted small">Teammates scan this in the app, or with their phone camera, to join instantly.</p>
            </section>
          )}

          {project.kickoff && (
            <section className="card stack">
              <div className="label">Kickoff</div>
              <div className="row"><Icon name="calendar" size={16} /><strong>{project.kickoff.label}</strong></div>
              {!isNative && (
                <button className="btn btn-small" style={{ justifySelf: 'start' }} disabled={busy} onClick={() => downloadKickoff(project.teamId).catch((err) => setActionError(errorMessage(err)))}>
                  Add to calendar
                </button>
              )}
            </section>
          )}

          {project.myStatus === 'invited' && (
            <section className="card stack">
              <h2>You are invited</h2>
              <p className="muted">{project.owner.name} asked you to join this team.</p>
              <div className="row">
                <button className="btn btn-primary grow" disabled={busy}
                  onClick={() => act(() => api(`/teams/${project.teamId}/invite/respond`, { body: { accept: true } }), 'You joined the team.')}>Accept</button>
                <button className="btn grow" disabled={busy}
                  onClick={() => act(() => api(`/teams/${project.teamId}/invite/respond`, { body: { accept: false } }), 'Invite declined.')}>Decline</button>
              </div>
            </section>
          )}

          {project.myStatus === 'requested' && <div className="note note-info">Your request is waiting for {project.owner.name}.</div>}

          {!project.myStatus && project.status === 'open' && (
            <section className="card stack">
              <h2>Ask to join</h2>
              <label className="field">
                <span>Role you would take</span>
                <select className="select" value={role} onChange={(e) => setRole(e.target.value)}>
                  <option value="">Any role</option>
                  {openRoles.map((r) => <option key={r.id} value={r.role}>{r.role}</option>)}
                </select>
              </label>
              <button className="btn btn-primary" disabled={busy}
                onClick={() => act(() => api(`/projects/${project.id}/join-requests`, { body: role ? { role } : {} }), 'Request sent to the project owner.')}>
                Request to join
              </button>
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
