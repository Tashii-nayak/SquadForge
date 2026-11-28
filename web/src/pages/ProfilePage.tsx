import { useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { DAYS, DOMAINS, DOMAIN_LABELS, SLOTS } from '../lib/format';
import { useLoad } from '../lib/useLoad';
import type { Profile } from '../types';
import { Avatar, ErrorNote, PageHeader } from '../components/ui';

/** Browser version of the profile editor. Inside the app the Profile tab is a native screen. */
export function ProfilePage() {
  const { user } = useAuth();
  // The profile can be missing if loading it failed (for example the API was unreachable).
  if (!user) return <ErrorNote message="Could not load your profile. Check your connection and reload." />;
  return <ProfileEditor user={user} />;
}

function ProfileEditor({ user }: { user: Profile }) {
  const { setUser, signOut } = useAuth();
  const catalogue = useLoad<{ items: { name: string; category: string }[] }>('/skills');
  const [form, setForm] = useState<Profile>(user);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const patch = (changes: Partial<Profile>) => {
    setForm((current) => ({ ...current, ...changes }));
    setSaved(false);
  };
  const hasSkill = (name: string) => form.skills.some((s) => s.name === name);
  const hasSlot = (day: number, slot: number) => form.availability.some((a) => a.day === day && a.slot === slot);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const updated = await api<Profile>('/me', {
        method: 'PUT',
        body: {
          name: form.name, headline: form.headline, bio: form.bio, interests: form.interests, experienceLevel: form.experienceLevel,
          skills: form.skills.map((s) => ({ name: s.name, level: s.level })), availability: form.availability,
        },
      });
      setUser(updated);
      setForm(updated);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const categories = [...new Set(catalogue.data?.items.map((s) => s.category) ?? [])];

  return (
    <>
      <PageHeader title="My profile" subtitle="Matching uses your skills, availability and interests. Keep them current."
        action={<button className="btn" onClick={signOut}>Sign out</button>} />
      <div className="stack-lg" style={{ maxWidth: 760 }}>
        <section className="card stack">
          <div className="row"><Avatar name={form.name || '?'} size={56} /><div><strong>{form.name}</strong><div className="muted small">{user.email}</div></div></div>
          <label className="field"><span>Name</span><input className="input" value={form.name} onChange={(e) => patch({ name: e.target.value })} maxLength={80} /></label>
          <label className="field"><span>Headline</span><input className="input" value={form.headline} onChange={(e) => patch({ headline: e.target.value })} maxLength={120} placeholder="Backend developer · 3rd year CSE" /></label>
          <label className="field"><span>About</span><textarea className="textarea" value={form.bio} onChange={(e) => patch({ bio: e.target.value })} maxLength={600} /></label>
          <label className="field">
            <span>Experience level: {form.experienceLevel} of 5</span>
            <input type="range" min={1} max={5} step={1} value={form.experienceLevel} onChange={(e) => patch({ experienceLevel: Number(e.target.value) })} />
          </label>
        </section>

        <section className="card stack">
          <h2>Skills</h2>
          {categories.map((category) => (
            <div key={category}>
              <div className="muted small" style={{ marginBottom: 6 }}>{category}</div>
              <div className="row-wrap">
                {catalogue.data!.items.filter((s) => s.category === category).map((s) => (
                  <button key={s.name} className={`chip${hasSkill(s.name) ? ' selected' : ''}`}
                    onClick={() => patch({ skills: hasSkill(s.name) ? form.skills.filter((x) => x.name !== s.name) : [...form.skills, { name: s.name, category, level: 3 }] })}>
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </section>

        <section className="card stack">
          <h2>Interests</h2>
          <div className="row-wrap">
            {DOMAINS.filter((d) => d !== 'general').map((d) => (
              <button key={d} className={`chip${form.interests.includes(d) ? ' selected' : ''}`}
                onClick={() => patch({ interests: form.interests.includes(d) ? form.interests.filter((x) => x !== d) : [...form.interests, d] })}>
                {DOMAIN_LABELS[d]}
              </button>
            ))}
          </div>
        </section>

        <section className="card stack">
          <h2>Availability</h2>
          <div className="slot-grid">
            <span />
            {DAYS.map((d) => <span key={d} className="head">{d}</span>)}
            {SLOTS.map((label, slot) => [
              <span key={label} className="muted">{label}</span>,
              ...DAYS.map((d, day) => (
                <button key={`${d}-${slot}`} className={`slot${hasSlot(day, slot) ? ' on' : ''}`} aria-label={`${d} ${label}`} aria-pressed={hasSlot(day, slot)}
                  onClick={() => patch({ availability: hasSlot(day, slot) ? form.availability.filter((a) => !(a.day === day && a.slot === slot)) : [...form.availability, { day, slot }] })} />
              )),
            ])}
          </div>
        </section>

        {error && <ErrorNote message={error} />}
        {saved && <div className="note note-good">Profile saved.</div>}
        <div><button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving' : 'Save profile'}</button></div>
      </div>
    </>
  );
}
