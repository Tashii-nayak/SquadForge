import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { DOMAINS, DOMAIN_LABELS } from '../lib/format';
import { useLoad } from '../lib/useLoad';
import type { ProjectDetail } from '../types';
import { Chip, ErrorNote, PageHeader } from '../components/ui';

interface RoleDraft { role: string; skills: string[] }

export function NewProjectPage() {
  const navigate = useNavigate();
  const skills = useLoad<{ items: { name: string; category: string }[] }>('/skills');
  const [title, setTitle] = useState('');
  const [domain, setDomain] = useState('fintech');
  const [description, setDescription] = useState('');
  const [teamSize, setTeamSize] = useState(4);
  const [roles, setRoles] = useState<RoleDraft[]>([{ role: '', skills: [] }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateRole = (index: number, patch: Partial<RoleDraft>) =>
    setRoles((current) => current.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const project = await api<ProjectDetail>('/projects', {
        body: { title, domain, description, teamSize, roles: roles.filter((r) => r.role.trim()) },
      });
      navigate(`/projects/${project.id}`, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="New project" subtitle="Describe the idea and the roles you still need. You get a team QR code right away." />
      <form className="card stack-lg" onSubmit={onSubmit} style={{ maxWidth: 680 }}>
        <label className="field">
          <span>Title</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required minLength={3} maxLength={100} placeholder="PocketLedger: expense splitting for roommates" />
        </label>
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <label className="field grow">
            <span>Domain</span>
            <select className="select" value={domain} onChange={(e) => setDomain(e.target.value)}>
              {DOMAINS.map((d) => <option key={d} value={d}>{DOMAIN_LABELS[d]}</option>)}
            </select>
          </label>
          <label className="field" style={{ width: 140 }}>
            <span>Team size</span>
            <input className="input" type="number" min={2} max={10} value={teamSize} onChange={(e) => setTeamSize(Number(e.target.value))} />
          </label>
        </div>
        <label className="field">
          <span>Description</span>
          <textarea className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} placeholder="What are you building and for whom?" />
        </label>
        <div className="stack">
          <h3>Roles you need</h3>
          {roles.map((role, index) => (
            <div key={index} className="why">
              <div className="row">
                <input className="input" placeholder="Role, e.g. Backend developer" value={role.role} onChange={(e) => updateRole(index, { role: e.target.value })} maxLength={50} />
                {roles.length > 1 && <button type="button" className="btn btn-small btn-danger" onClick={() => setRoles(roles.filter((_, i) => i !== index))}>Remove</button>}
              </div>
              <div className="row-wrap">
                {role.skills.map((s) => (
                  <button type="button" key={s} className="chip selected" onClick={() => updateRole(index, { skills: role.skills.filter((x) => x !== s) })}>{s} ×</button>
                ))}
                {role.skills.length < 6 && (
                  <select className="select" style={{ width: 180 }} value="" aria-label="Add a skill"
                    onChange={(e) => e.target.value && updateRole(index, { skills: [...role.skills, e.target.value] })}>
                    <option value="">Add a skill</option>
                    {skills.data?.items.filter((s) => !role.skills.includes(s.name)).map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
                  </select>
                )}
                {role.skills.length === 0 && <Chip tone="muted">No skills yet</Chip>}
              </div>
            </div>
          ))}
          {roles.length < 8 && <button type="button" className="btn btn-small" style={{ justifySelf: 'start' }} onClick={() => setRoles([...roles, { role: '', skills: [] }])}>Add another role</button>}
        </div>
        {error && <ErrorNote message={error} />}
        <div className="row">
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Creating' : 'Create project'}</button>
          <button type="button" className="btn btn-ghost" onClick={() => navigate(-1)}>Cancel</button>
        </div>
      </form>
    </>
  );
}
