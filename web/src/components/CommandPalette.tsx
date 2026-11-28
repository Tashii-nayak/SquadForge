// Command palette (Ctrl/Cmd + K): jump anywhere, find a project, or hand a sentence to the concierge.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import type { Paged, ProjectSummary } from '../types';
import { Icon } from './icons';

interface Item { key: string; group: string; label: string; hint?: string; icon: string; run: () => void }

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const { signOut } = useAuth();
  const { mode, toggle } = useTheme();
  const [query, setQuery] = useState('');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setProjects([]);
    setActive(0);
    // Wait for the element to exist before focusing it.
    const timer = setTimeout(() => input.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  // Project search, debounced.
  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) {
      setProjects([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api<Paged<ProjectSummary>>(`/projects?q=${encodeURIComponent(q)}&limit=5`, { signal: controller.signal })
        .then((res) => setProjects(res.items))
        .catch(() => {});
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, open]);

  const items = useMemo<Item[]>(() => {
    const go = (path: string) => () => navigate(path);
    const pages: Item[] = [
      { key: 'p-projects', group: 'Go to', label: 'Projects', icon: 'feed', run: go('/') },
      { key: 'p-concierge', group: 'Go to', label: 'Concierge', icon: 'spark', run: go('/concierge') },
      { key: 'p-teams', group: 'Go to', label: 'My teams', icon: 'team', run: go('/teams') },
      { key: 'p-inbox', group: 'Go to', label: 'Inbox', icon: 'inbox', run: go('/inbox') },
      { key: 'p-dashboard', group: 'Go to', label: 'Dashboard', icon: 'chart', run: go('/dashboard') },
      { key: 'p-profile', group: 'Go to', label: 'Profile', icon: 'user', run: go('/profile') },
      { key: 'a-new', group: 'Actions', label: 'New project', icon: 'plus', run: go('/projects/new') },
      { key: 'a-theme', group: 'Actions', label: mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', icon: mode === 'dark' ? 'sun' : 'moon', run: toggle },
      { key: 'a-out', group: 'Actions', label: 'Sign out', icon: 'out', run: signOut },
    ];
    const q = query.trim().toLowerCase();
    const matching = q ? pages.filter((p) => p.label.toLowerCase().includes(q)) : pages;
    const found: Item[] = projects.map((p) => ({
      key: `proj-${p.id}`, group: 'Projects', label: p.title, hint: `${p.memberCount}/${p.teamSize}`, icon: 'feed', run: go(`/projects/${p.id}`),
    }));
    const ask: Item[] = query.trim().length >= 8
      ? [{ key: 'ask', group: 'Concierge', label: `Build a team: "${query.trim()}"`, icon: 'spark', run: go(`/concierge?goal=${encodeURIComponent(query.trim())}`) }]
      : [];
    return [...matching, ...found, ...ask];
  }, [query, projects, mode, navigate, toggle, signOut]);

  useEffect(() => setActive((i) => Math.min(i, Math.max(0, items.length - 1))), [items.length]);

  if (!open) return null;

  function choose(item: Item | undefined) {
    if (!item) return;
    onClose();
    item.run();
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => (i + 1) % Math.max(1, items.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => (i - 1 + items.length) % Math.max(1, items.length));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(items[active]);
    } else if (event.key === 'Escape') {
      onClose();
    }
  }

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <input ref={input} autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Jump to a page, find a project, or describe the team you need" aria-label="Command" />
        <div className="palette-list" role="listbox">
          {items.length === 0 && <div className="palette-group">Nothing matches</div>}
          {items.map((item, index) => (
            <div key={item.key}>
              {(index === 0 || items[index - 1].group !== item.group) && <div className="palette-group">{item.group}</div>}
              <button className={`palette-item${index === active ? ' active' : ''}`} role="option" aria-selected={index === active}
                onMouseEnter={() => setActive(index)} onClick={() => choose(item)}>
                <Icon name={item.icon} size={16} />
                <span>{item.label}</span>
                {item.hint && <span className="muted num">{item.hint}</span>}
              </button>
            </div>
          ))}
        </div>
        <div className="palette-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>
      </div>
    </div>
  );
}
