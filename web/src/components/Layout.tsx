import { useEffect, useState, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { useLive } from '../lib/live';
import { useTheme } from '../lib/theme';
import { isNative } from '../lib/native';
import { useLoad } from '../lib/useLoad';
import type { Notification } from '../types';
import { Avatar } from './ui';
import { Icon } from './icons';
import { CommandPalette } from './CommandPalette';

const NAV = [
  { to: '/', label: 'Projects', icon: 'feed' },
  { to: '/concierge', label: 'Concierge', icon: 'spark' },
  { to: '/teams', label: 'My teams', icon: 'team' },
  { to: '/inbox', label: 'Inbox', icon: 'inbox' },
  { to: '/dashboard', label: 'Dashboard', icon: 'chart' },
];

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function Layout({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth();
  const { mode, toggle } = useTheme();
  const { connected, retired } = useLive();
  const { data } = useLoad<{ items: Notification[]; unread: number }>('/notifications');
  const unread = data?.unread ?? 0;
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Inside the app the native shell draws the tab bar, so the web layer shows content only.
  if (isNative) return <main className="content content-native">{children}</main>;

  return (
    <div className="shell">
      <aside className="sidebar">
        <NavLink to="/" className="brand">
          <img src="/favicon.svg" alt="" width={24} height={24} />
          <span>Quorum</span>
        </NavLink>
        <button className="jump" onClick={() => setPaletteOpen(true)}>
          <Icon name="search" size={15} />
          <span>Search or jump to</span>
          <kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        <nav className="nav">
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.to === '/'} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
              <Icon name={item.icon} size={17} />
              <span>{item.label}</span>
              {item.to === '/inbox' && unread > 0 && <span className="badge">{unread}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className={`live${connected ? ' on' : ''}`}
            title={connected ? 'Changes appear as they happen' : retired ? 'This account is live in other tabs, so this one refreshes on a timer' : 'Reconnecting; refreshing every 20 seconds meanwhile'}>
            <i /> {connected ? 'Live' : retired ? 'Refreshing every 20 s' : 'Reconnecting'}
          </div>
          <button className="nav-link" onClick={toggle}>
            <Icon name={mode === 'dark' ? 'sun' : 'moon'} size={17} />
            <span>{mode === 'dark' ? 'Light theme' : 'Dark theme'}</span>
          </button>
          {user && (
            <NavLink to="/profile" className={({ isActive }) => `nav-link me${isActive ? ' active' : ''}`}>
              <Avatar name={user.name} size={20} />
              <span>{user.name}</span>
            </NavLink>
          )}
          <button className="nav-link" onClick={signOut}>
            <Icon name="out" size={17} />
            <span>Sign out</span>
          </button>
        </div>
      </aside>
      <div className="main-col">
        <header className="topbar">
          <NavLink to="/" className="brand">
            <img src="/favicon.svg" alt="" width={22} height={22} />
            <span>Quorum</span>
          </NavLink>
          <div className="row">
            <button className="btn btn-ghost btn-small" onClick={() => setPaletteOpen(true)} aria-label="Search"><Icon name="search" size={17} /></button>
            <button className="btn btn-ghost btn-small" onClick={toggle} aria-label="Toggle theme"><Icon name={mode === 'dark' ? 'sun' : 'moon'} size={17} /></button>
            {user && <NavLink to="/profile" aria-label="Profile"><Avatar name={user.name} size={26} /></NavLink>}
          </div>
        </header>
        <main className="content">{children}</main>
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
