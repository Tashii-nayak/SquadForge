import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { timeAgo } from '../lib/format';
import { useLoad } from '../lib/useLoad';
import type { Message, Notification } from '../types';
import { Avatar, Chip, Empty, ErrorNote, PageHeader, Spinner } from '../components/ui';

type Tab = 'notifications' | 'inbox' | 'sent';

export function InboxPage() {
  const [tab, setTab] = useState<Tab>('notifications');
  const notifications = useLoad<{ items: Notification[]; unread: number }>('/notifications');
  const messages = useLoad<{ items: Message[] }>(tab === 'notifications' ? null : `/messages?box=${tab}`);

  // Opening the inbox marks notifications as read (the list keeps its dots until the next load).
  useEffect(() => {
    if (notifications.data?.unread) api('/notifications/read', { method: 'POST' }).catch(() => {});
  }, [notifications.data?.unread]);

  return (
    <>
      <PageHeader title="Inbox" subtitle="Invites, replies and messages." />
      <div className="tabs" style={{ maxWidth: 420, marginBottom: 16 }}>
        {(['notifications', 'inbox', 'sent'] as Tab[]).map((t) => (
          <button key={t} className={`tab${tab === t ? ' active' : ''}`} onClick={() => setTab(t)}>
            {t === 'notifications' ? 'Notifications' : t === 'inbox' ? 'Messages' : 'Sent'}
          </button>
        ))}
      </div>

      {tab === 'notifications' ? (
        <section className="card">
          {notifications.error && <ErrorNote message={notifications.error} onRetry={notifications.reload} />}
          {notifications.loading && !notifications.data && <Spinner />}
          {notifications.data?.items.length === 0 && <Empty title="Nothing yet">Invites and replies will show up here.</Empty>}
          {notifications.data?.items.map((n) => (
            <div key={n.id} className="list-row">
              {!n.read ? <span className="unread-dot" /> : <span style={{ width: 8 }} />}
              <div className="grow">
                <strong>{n.title}</strong>
                <div>{n.body}</div>
                <div className="muted small">{timeAgo(n.createdAt)}</div>
              </div>
              {n.data.projectId && <Link className="btn btn-small" to={`/projects/${n.data.projectId}`}>Open</Link>}
            </div>
          ))}
        </section>
      ) : (
        <section className="card">
          {messages.error && <ErrorNote message={messages.error} onRetry={messages.reload} />}
          {messages.loading && <Spinner />}
          {!messages.loading && messages.data?.items.length === 0 && <Empty title="No messages">{tab === 'sent' ? 'Intros you approve will appear here.' : 'Messages from other students will appear here.'}</Empty>}
          {!messages.loading && messages.data?.items.map((m) => (
            <div key={m.id} className="list-row">
              <Avatar name={m.otherUser.name} />
              <div className="grow">
                <div className="row-wrap">
                  <strong>{tab === 'sent' ? `To ${m.otherUser.name}` : m.otherUser.name}</strong>
                  {m.aiDrafted && <Chip tone="accent">AI-assisted, approved by sender</Chip>}
                  <span className="muted small">{timeAgo(m.createdAt)}</span>
                </div>
                <p style={{ marginTop: 4 }}>{m.body}</p>
              </div>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
