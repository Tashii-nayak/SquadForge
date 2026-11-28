import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { DOMAINS, DOMAIN_LABELS, timeAgo } from '../lib/format';
import { isNative, sendToNative } from '../lib/native';
import { useLoad } from '../lib/useLoad';
import type { Paged, ProjectSummary } from '../types';
import { Chip, DomainChip, Empty, ErrorNote, PageHeader, Spinner } from '../components/ui';
import { Icon } from '../components/icons';

export function ProjectCard({ project }: { project: ProjectSummary }) {
  const open = project.roles.filter((r) => !r.filled);
  return (
    <Link to={`/projects/${project.id}`} className="card card-link">
      <article className="project-card">
        <div className="row-wrap">
          <DomainChip domain={project.domain} />
          {project.status !== 'open' && <Chip tone="warn">{project.status === 'full' ? 'Team full' : 'Closed'}</Chip>}
        </div>
        <h3>{project.title}</h3>
        <p className="muted small">{project.description}</p>
        <div className="row-wrap">
          {open.flatMap((r) => r.skills).filter((s, i, all) => all.indexOf(s) === i).slice(0, 5).map((s) => <Chip key={s}>{s}</Chip>)}
        </div>
        <div className="project-meta">
          <span>{project.owner.name} · {timeAgo(project.createdAt)}</span>
          <span>{project.memberCount}/{project.teamSize} members · {open.length} open role{open.length === 1 ? '' : 's'}</span>
        </div>
      </article>
    </Link>
  );
}

export function FeedPage() {
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [domain, setDomain] = useState('');
  const [skill, setSkill] = useState('');
  const [items, setItems] = useState<ProjectSummary[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const skills = useLoad<{ items: { name: string; category: string }[] }>('/skills');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedQ) params.set('q', debouncedQ);
    if (domain) params.set('domain', domain);
    if (skill) params.set('skill', skill);
    return params.toString();
  }, [debouncedQ, domain, skill]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api<Paged<ProjectSummary>>(`/projects?${query}&page=1&limit=12`, { signal: controller.signal })
      .then((res) => {
        setItems(res.items);
        setHasMore(res.hasMore);
        setPage(1);
        // The unfiltered first page is what the native shell shows when the phone is offline.
        if (!query) sendToNative({ type: 'CACHE_PUT', key: 'feed', data: res.items });
      })
      .catch((err) => (err as Error).name !== 'AbortError' && setError(errorMessage(err)))
      .finally(() => !controller.signal.aborted && setLoading(false));
    return () => controller.abort();
  }, [query]);

  async function loadMore() {
    try {
      const res = await api<Paged<ProjectSummary>>(`/projects?${query}&page=${page + 1}&limit=12`);
      setItems((current) => [...current, ...res.items]);
      setHasMore(res.hasMore);
      setPage(page + 1);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <>
      <PageHeader
        title="Projects looking for teammates"
        subtitle="Filter by what you can do, or let the concierge build a team for your own idea."
        action={(
          <div className="row">
            {isNative && (
              <button className="btn" onClick={() => sendToNative({ type: 'OPEN_SCANNER' })}><Icon name="qr" /> Scan to join</button>
            )}
            <Link className="btn btn-primary" to="/projects/new"><Icon name="plus" /> New project</Link>
          </div>
        )}
      />
      <div className="filters">
        <input className="input" placeholder="Search projects" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search projects" />
        <select className="select" value={skill} onChange={(e) => setSkill(e.target.value)} aria-label="Filter by skill">
          <option value="">Any skill</option>
          {skills.data?.items.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
        </select>
      </div>
      <div className="row-wrap" style={{ marginBottom: 18 }}>
        <button className={`chip${domain === '' ? ' selected' : ''}`} onClick={() => setDomain('')}>All</button>
        {DOMAINS.filter((d) => d !== 'general').map((d) => (
          <button key={d} className={`chip${domain === d ? ' selected' : ''}`} onClick={() => setDomain(domain === d ? '' : d)}>{DOMAIN_LABELS[d]}</button>
        ))}
      </div>
      {error && <ErrorNote message={error} />}
      {loading ? <Spinner label="Loading projects" /> : items.length === 0 ? (
        <Empty title="No projects match these filters">Try another skill or domain, or start your own project.</Empty>
      ) : (
        <>
          <div className="grid-2">{items.map((p) => <ProjectCard key={p.id} project={p} />)}</div>
          {hasMore && <div style={{ textAlign: 'center', marginTop: 18 }}><button className="btn" onClick={loadMore}>Show more</button></div>}
        </>
      )}
    </>
  );
}
