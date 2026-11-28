import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { Profile } from '../types';
import { ErrorNote } from '../components/ui';

type AuthResponse = { token: string; user: Profile };

export function LoginPage() {
  const { signIn } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(body: Record<string, string>, path: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await api<AuthResponse>(path, { body });
      signIn(res.token, res.user);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (mode === 'login') submit({ email, password }, '/auth/login');
    else submit({ name, email, password }, '/auth/register');
  }

  return (
    <div className="login">
      <section className="login-hero">
        <div className="brand" style={{ padding: 0 }}><img src="/favicon.svg" alt="" width={28} height={28} /><span>Quorum</span></div>
        <h1>The right team, <mark>with reasons.</mark></h1>
        <p>Quorum builds hackathon teams that can actually work together: skills covered, a time everyone is free, and an explanation for every choice.</p>
        <ul>
          <li>Compares whole teams, not just individuals</li>
          <li>Finds a kickoff time that suits everyone</li>
          <li>Refine in plain words: more senior, weekends only</li>
          <li>Every step is logged, and nothing is sent until you approve</li>
        </ul>
      </section>
      <section className="login-form">
        <form className="card" onSubmit={onSubmit}>
          <div className="tabs" role="tablist">
            <button type="button" className={`tab${mode === 'login' ? ' active' : ''}`} onClick={() => setMode('login')}>Sign in</button>
            <button type="button" className={`tab${mode === 'register' ? ' active' : ''}`} onClick={() => setMode('register')}>Create account</button>
          </div>
          {mode === 'register' && (
            <label className="field">
              <span>Full name</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} autoComplete="name" />
            </label>
          )}
          <label className="field">
            <span>Email</span>
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </label>
          <label className="field">
            <span>Password</span>
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={mode === 'register' ? 8 : 1}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
          </label>
          {error && <ErrorNote message={error} />}
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Please wait' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => submit({ email: 'demo@quorum.test', password: 'demo1234' }, '/auth/login')}>
            Use the demo account
          </button>
        </form>
      </section>
    </div>
  );
}
