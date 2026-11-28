import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { DAYS, DOMAIN_LABELS, SLOTS, percent } from '../lib/format';
import { isNative, onNativeMessage, sendToNative } from '../lib/native';
import { useServerEvents } from '../lib/live';
import { useLoad } from '../lib/useLoad';
import type { Evaluation, Proposal, ProposalResult, ProposalRole, ProposalVersion, Step, TeamSummary } from '../types';
import { Avatar, Bar, Chip, ErrorNote, PageHeader } from '../components/ui';
import { Icon } from '../components/icons';

const EXAMPLES = [
  'Build my team for a fintech hack (need React + backend + pitch)',
  'I need a designer and a mobile developer for a healthtech app',
  'Looking for an ML engineer and someone to pitch an edtech idea',
];
const REFINEMENTS = ['More senior', 'Weekends only', 'More formal', 'Shorter messages', 'Add a designer'];

// Shown while a first run is in flight; replaced by the recorded steps when it returns.
const MODE_LABEL: Record<Step['mode'], string> = { code: 'Code', llm: 'AI', rules: 'Rules', user: 'You' };
const DECIDED_BY: Record<string, string> = { llm: 'AI decided each step', rules: 'Rules decided each step (no AI key set)', mixed: 'AI decided; rules stood in where its answer was unusable' };

interface Choice { message: string; included: boolean }

// Browser speech recognition (Chrome, Safari). Inside the app the native microphone is used instead.
type SpeechCtor = new () => { lang: string; interimResults: boolean; start: () => void; stop: () => void; onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: (() => void) | null };
const BrowserSpeech: SpeechCtor | undefined = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

/**
 * Editing state for a proposal. When it replaces an earlier version, a message the user edited by
 * hand survives if the same person is still in that role and the server's draft did not change;
 * the Invite tick carries over only for the same person.
 */
function choicesFor(proposal: Proposal, previous: Proposal | null = null, keep: Record<string, Choice> = {}): Record<string, Choice> {
  const next: Record<string, Choice> = {};
  for (const role of proposal.result.roles) {
    if (!role.pick) continue;
    const before = previous?.result.roles.find((r) => r.role === role.role)?.pick;
    const samePerson = before?.user.id === role.pick.user.id;
    const kept = keep[role.role];
    const edited = samePerson && kept && kept.message !== (before?.draft ?? '') && (before?.draft ?? '') === (role.pick.draft ?? '');
    next[role.role] = { message: edited ? kept.message : role.pick.draft ?? '', included: samePerson && kept ? kept.included : true };
  }
  return next;
}

export function ConciergePage() {
  const [params] = useSearchParams();
  const teams = useLoad<{ items: TeamSummary[] }>('/teams/mine');
  const owned = useMemo(() => (teams.data?.items ?? []).filter((t) => t.isOwner && t.projectStatus === 'open'), [teams.data]);

  const [goal, setGoal] = useState(params.get('goal') ?? '');
  const [projectId, setProjectId] = useState(params.get('projectId') ?? '');
  const [listening, setListening] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'running' | 'review' | 'sent'>('idle');
  /** Steps reported live by the workflow while it runs (also during a refinement). */
  const [liveSteps, setLiveSteps] = useState<Step[]>([]);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [history, setHistory] = useState<ProposalVersion[]>([]);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [bookKickoff, setBookKickoff] = useState(true);
  const [projectTitle, setProjectTitle] = useState('');
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ projectId: string; invitesSent: number; kickoff: { label: string } | null } | null>(null);
  const recognition = useRef<InstanceType<SpeechCtor> | null>(null);

  // Coming back to this page: an unfinished proposal is still pending on the server, so reopen it
  // instead of leaving it stranded. Skipped when the page was opened for something specific:
  // a goal handed over from the palette, or "find teammates" for a particular project.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || params.get('goal') || params.get('projectId')) return;
    resumed.current = true;
    api<{ items: { id: string; status: string }[] }>('/agent/proposals')
      .then(async ({ items }) => {
        const pending = items.find((p) => p.status === 'pending');
        if (!pending) return;
        const full = await api<Proposal>(`/agent/proposals/${pending.id}`);
        setGoal(full.goal);
        setProjectId(full.projectId ?? '');
        await show(full);
        setPhase((current) => (current === 'idle' ? 'review' : current));
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A goal handed over from the command palette.
  useEffect(() => {
    const handed = params.get('goal');
    if (handed && phase === 'idle') setGoal(handed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  // Voice: text recognised by the device arrives over the bridge and fills the goal box.
  useEffect(() => onNativeMessage((message) => {
    if (message.type !== 'VOICE_TEXT') return;
    // An empty result (permission denied, nothing heard) must not wipe what the user typed.
    if (message.text.trim()) setGoal(message.text);
    if (message.final) setListening(false);
  }), []);

  function toggleVoice() {
    if (isNative) {
      setListening(true);
      sendToNative({ type: 'START_VOICE' });
      return;
    }
    if (!BrowserSpeech) return;
    if (listening) {
      recognition.current?.stop();
      return;
    }
    const rec = new BrowserSpeech();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.onresult = (event) => setGoal(Array.from(event.results as ArrayLike<any>).map((r) => r[0].transcript).join(' '));
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognition.current = rec;
    setListening(true);
    rec.start();
  }

  async function show(next: Proposal, previous: Proposal | null = null, keep: Record<string, Choice> = {}) {
    setProposal(next);
    setChoices(choicesFor(next, previous, keep));
    // The kickoff is only pre-ticked when it suits everyone; a change can turn it into a partial one.
    setBookKickoff(Boolean(next.result.kickoff?.forAll));
    const domain = next.result.requirement.domain;
    setProjectTitle((title) => title || (domain === 'general' ? 'Hackathon team' : `${DOMAIN_LABELS[domain]} hackathon team`));
    const { items } = await api<{ items: ProposalVersion[] }>(`/agent/proposals/${next.id}/history`).catch(() => ({ items: [] }));
    setHistory(items);
  }

  // The workflow reports each step as it happens; show them while this page is waiting on it.
  const waiting = phase === 'running' || busy;
  useServerEvents((event) => {
    if (event.type !== 'agent.step' || !waiting) return;
    setLiveSteps((steps) => [...steps, event.payload.step as Step].slice(-14));
  });

  async function run() {
    setError(null);
    setPhase('running');
    setLiveSteps([]);
    try {
      const result = await api<Proposal>('/agent/run', { body: { goal: goal.trim(), ...(projectId ? { projectId } : {}) } });
      setProjectTitle('');
      await show(result);
      setPhase('review');
    } catch (err) {
      setError(errorMessage(err));
      setPhase('idle');
    }
  }

  /** Every change to a proposal goes through the server and comes back as a new version. */
  async function refine(body: { instruction: string } | { pin: { role: string; userId: string } }) {
    if (!proposal) return;
    setBusy(true);
    setError(null);
    setLiveSteps([]);
    try {
      const next = await api<Proposal>(`/agent/proposals/${proposal.id}/refine`, { body });
      setInstruction('');
      await show(next, proposal, choices);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!proposal) return;
    setBusy(true);
    setError(null);
    try {
      const picks = proposal.result.roles
        .filter((r) => r.pick && choices[r.role]?.included && choices[r.role].message.trim())
        .map((r) => ({ role: r.role, userId: r.pick!.user.id, message: choices[r.role].message.trim() }));
      const res = await api<{ projectId: string; invitesSent: number; kickoff: { label: string } | null }>(`/agent/proposals/${proposal.id}/approve`, {
        body: { picks, includeKickoff: bookKickoff && Boolean(proposal.result.kickoff), ...(proposal.projectId || projectTitle.trim().length < 3 ? {} : { projectTitle: projectTitle.trim() }) },
      });
      setSent(res);
      setPhase('sent');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    if (proposal) await api(`/agent/proposals/${proposal.id}/reject`, { method: 'POST' }).catch(() => {});
    reset();
  }

  function reset() {
    setProposal(null);
    setHistory([]);
    setChoices({});
    setSent(null);
    setPhase('idle');
    setError(null);
  }

  const setChoice = (role: string, patch: Partial<Choice>) => setChoices((current) => ({ ...current, [role]: { ...current[role], ...patch } }));
  const includedCount = proposal ? proposal.result.roles.filter((r) => r.pick && choices[r.role]?.included && choices[r.role].message.trim()).length : 0;
  const canSpeak = isNative || Boolean(BrowserSpeech);
  const result = proposal?.result;

  return (
    <>
      <PageHeader title="Concierge" subtitle="Describe the team you need. The concierge compares whole teams, not just individuals, explains its choice, and sends nothing until you approve." />

      {phase !== 'sent' && phase !== 'review' && (
        <section className="card composer">
          <div className="goal-row">
            <textarea className="textarea" rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} maxLength={500}
              placeholder="Build my team for a fintech hack (need React + backend + pitch)" aria-label="Your goal" disabled={phase === 'running'} />
            {canSpeak && (
              <button className={`mic${listening ? ' listening' : ''}`} onClick={toggleVoice} aria-label={listening ? 'Stop listening' : 'Speak your goal'} disabled={phase === 'running'}>
                <Icon name="mic" size={18} />
              </button>
            )}
          </div>
          {phase === 'idle' && (
            <div className="row-wrap">
              {EXAMPLES.map((example) => <button key={example} className="chip" onClick={() => setGoal(example)}>{example}</button>)}
            </div>
          )}
          <div className="spread" style={{ flexWrap: 'wrap' }}>
            <select className="select" style={{ width: 'auto', maxWidth: '100%' }} value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project" disabled={phase !== 'idle'}>
              <option value="">Start a new project from this goal</option>
              {owned.map((t) => <option key={t.projectId} value={t.projectId}>For: {t.title}</option>)}
            </select>
            <button className="btn btn-primary" onClick={run} disabled={goal.trim().length < 8 || phase === 'running'}>
              <Icon name="spark" size={16} /> Build team
            </button>
          </div>
        </section>
      )}

      {error && <div style={{ marginTop: 14 }}><ErrorNote message={error} /></div>}

      {phase === 'running' && (
        <section className="card" style={{ marginTop: 20, maxWidth: 520 }}>
          <div className="label" style={{ marginBottom: 6 }}>Working</div>
          <LiveSteps steps={liveSteps} />
        </section>
      )}

      {phase === 'review' && proposal && result && (
        <>
          <section className="card spread" style={{ flexWrap: 'wrap' }}>
            <div>
              <div className="label">Goal · version {proposal.version}</div>
              <div>{proposal.goal}</div>
            </div>
            <div className="row-wrap">
              <Chip tone="accent">{DOMAIN_LABELS[result.requirement.domain]}</Chip>
              {result.constraints.minExperience && <Chip>Level {result.constraints.minExperience}+</Chip>}
              {result.constraints.weekendsOnly && <Chip>Weekends only</Chip>}
              {result.constraints.exclude.length > 0 && <Chip>{result.constraints.exclude.length} left out</Chip>}
              {Object.keys(result.constraints.pins).length > 0 && <Chip>{Object.keys(result.constraints.pins).length} fixed by you</Chip>}
              <Chip>{result.constraints.tone} tone</Chip>
            </div>
          </section>

          <div className="concierge-grid">
            <div className={`stack-lg${busy ? ' busy' : ''}`}>
              <section className="card stack-lg">
                <div className="score-hero">
                  <div>
                    <div className="label">Team score</div>
                    <div className="score-number">{Math.round(result.team.score * 100)}<small> / 100</small></div>
                    <div className="muted small">Best of {result.team.considered.toLocaleString('en')} possible teams</div>
                  </div>
                  <div className="parts">
                    {([['fit', 'Individual fit'], ['schedule', 'Shared schedule'], ['coverage', 'Skill coverage']] as const).map(([key, label]) => (
                      <div key={key} className="part">
                        <span>{label} <span className="muted">· {percent(result.weights.team[key])}</span></span>
                        <Bar value={result.team.parts[key]} />
                        <span>{percent(result.team.parts[key])}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="divider" />
                <div className="stack">
                  <div className="label">Skills covered by the team</div>
                  <div className="row-wrap">
                    {result.team.coverage.map((c) => (
                      <Chip key={c.skill} tone={c.credit === 1 ? 'good' : c.credit > 0 ? 'warn' : 'muted'}>
                        {c.skill}{c.credit === 1 ? '' : c.via ? ` · via ${c.via}` : ' · missing'}
                      </Chip>
                    ))}
                  </div>
                </div>
              </section>

              <RequirementsCheck result={result} />

              <Schedule proposal={proposal} book={bookKickoff} onBook={setBookKickoff} />

              {result.roles.map((role) => (
                <MemberCard key={role.role} role={role} choice={choices[role.role]} onChange={(patch) => setChoice(role.role, patch)}
                  onSwap={(userId) => refine({ pin: { role: role.role, userId } })} fixed={Boolean(result.constraints.pins[role.role])} />
              ))}

              <section className="card stack">
                <h2>Suggested role split</h2>
                {result.roleSplit.map((m) => (
                  <div key={m.userId}>
                    <div className="row"><strong>{m.name}</strong><Chip>{m.role}</Chip></div>
                    <ul className="reasons" style={{ marginTop: 4 }}>{m.responsibilities.map((r) => <li key={r}>{r}</li>)}</ul>
                  </div>
                ))}
                <div className="divider" />
                <h3>Next steps</h3>
                <ol className="reasons">{result.nextSteps.map((s) => <li key={s}>{s}</li>)}</ol>
              </section>
            </div>

            <aside className="side">
              <section className="card stack">
                <h2>Refine</h2>
                {busy && <LiveSteps steps={liveSteps} compact />}
                <form className="row" onSubmit={(e) => { e.preventDefault(); if (instruction.trim().length >= 3) refine({ instruction: instruction.trim() }); }}>
                  <input className="input" value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Ask for a change" maxLength={300} aria-label="Refinement" disabled={busy} />
                  <button className="btn btn-primary" disabled={busy || instruction.trim().length < 3} aria-label="Apply change"><Icon name="send" size={15} /></button>
                </form>
                <div className="row-wrap">
                  {REFINEMENTS.map((r) => <button key={r} className="chip" disabled={busy} onClick={() => refine({ instruction: r })}>{r}</button>)}
                </div>
                <p className="muted small">Each change produces a new version. Only the latest can be approved.</p>
                {history.length > 1 && (
                  <div>
                    {history.map((v) => (
                      <div key={v.id} className={`version${v.id === proposal.id ? ' current' : ''}`}>
                        <code>v{v.version}</code>
                        <span className={v.id === proposal.id ? '' : 'muted'}>{v.instruction ?? 'First proposal'}</span>
                        <span className="muted num">{v.teamScore === null ? '' : Math.round(v.teamScore * 100)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="card stack">
                <div className="spread">
                  <h2>Run log</h2>
                  <Chip tone={result.agent?.decidedBy === 'rules' ? 'default' : 'accent'}>{result.agent ? (result.agent.decidedBy === 'rules' ? 'Rules agent' : 'AI agent') : result.llmUsed ? 'AI + code' : 'Rules + code'}</Chip>
                </div>
                <div className="steps">
                  {proposal.steps.map((step, i) => (
                    <div key={`${step.tool}-${i}`} className="step done">
                      <span className="step-dot"><Icon name="check" size={11} /></span>
                      <div>
                        <div>{step.label}</div>
                        <div className="muted small">{step.detail}</div>
                        <div className="step-meta"><span>{MODE_LABEL[step.mode]}</span><span className="num">{step.ms} ms</span></div>
                      </div>
                    </div>
                  ))}
                </div>
                {result.agent && (
                  <p className="muted small">
                    {DECIDED_BY[result.agent.decidedBy]}{result.agent.model ? ` · ${result.agent.model}` : ''}. {result.agent.turns} decisions, {result.agent.toolCalls} tool calls, {result.agent.refinementRounds} refinement round{result.agent.refinementRounds === 1 ? '' : 's'}. Matching and the requirements check are always code.
                  </p>
                )}
              </section>
            </aside>
          </div>

          <div className="sticky-actions" style={{ marginTop: 20 }}>
            {proposal.projectId ? (
              <span className="muted small">Invites will be added to your project.</span>
            ) : (
              <label className="row grow" style={{ minWidth: 220 }}>
                <span className="muted small" style={{ whiteSpace: 'nowrap' }}>Project name</span>
                <input className="input" value={projectTitle} onChange={(e) => setProjectTitle(e.target.value)} maxLength={100} />
              </label>
            )}
            <div className="row">
              <button className="btn btn-ghost" onClick={discard} disabled={busy}>Discard</button>
              <button className="btn btn-primary" onClick={approve} disabled={busy || includedCount === 0}>
                Approve and send {includedCount} invite{includedCount === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        </>
      )}

      {phase === 'sent' && sent && (
        <section className="card stack" style={{ maxWidth: 520 }}>
          <div className="note note-good">
            <span>{sent.invitesSent} invite{sent.invitesSent === 1 ? '' : 's'} sent{sent.kickoff ? `, kickoff booked for ${sent.kickoff.label}` : ''}.</span>
          </div>
          <p className="muted">Each person received your message and a notification. This page and your project update live when they reply.</p>
          <div className="row">
            <Link className="btn btn-primary" to={`/projects/${sent.projectId}`}>Open the project</Link>
            <button className="btn" onClick={() => { setGoal(''); reset(); }}>Start another</button>
          </div>
        </section>
      )}
    </>
  );
}

function Schedule({ proposal, book, onBook }: { proposal: Proposal; book: boolean; onBook: (value: boolean) => void }) {
  const { team, kickoff } = proposal.result;
  const common = new Set(team.commonSlots.map((s) => `${s.day}:${s.slot}`));
  return (
    <section className="card stack">
      <div className="spread" style={{ flexWrap: 'wrap' }}>
        <h2>When the team can meet</h2>
        <div className="legend">
          <span><i style={{ background: 'var(--accent-soft)', borderColor: 'var(--accent)' }} />Everyone free</span>
          <span><i style={{ background: 'var(--accent)', borderColor: 'var(--accent)' }} />Kickoff</span>
        </div>
      </div>
      <div className="heat" role="table" aria-label="Team availability">
        <span />
        {DAYS.map((d) => <span key={d} className="head">{d}</span>)}
        {SLOTS.map((label, slot) => [
          <span key={label}>{label}</span>,
          ...DAYS.map((d, day) => {
            const n = team.slotCounts[`${day}:${slot}`] ?? 0;
            const isKickoff = kickoff?.day === day && kickoff.slot === slot;
            const cls = isKickoff ? ' kick' : common.has(`${day}:${slot}`) ? ' all' : n > 0 ? ' some' : '';
            return <span key={`${d}-${slot}`} className={`heat-cell${cls}`} title={`${d} ${label}: ${n} of ${team.people} free`}>{n > 0 ? n : ''}</span>;
          }),
        ])}
      </div>
      <p className="muted small">Numbers show how many of the {team.people} people (you included) are free in that slot.{team.posted < team.people ? ` ${team.people - team.posted} of them ${team.people - team.posted === 1 ? 'has' : 'have'} not shared availability, which lowers the schedule score.` : ''}</p>
      {kickoff ? (
        <label className="row">
          <input type="checkbox" checked={book} onChange={(e) => onBook(e.target.checked)} />
          <span>
            <Icon name="calendar" size={15} /> Book the kickoff for <strong>{kickoff.label}</strong>
            <span className="muted"> · {kickoff.forAll ? 'everyone is free' : `${kickoff.available} of ${kickoff.total} are confirmed free`}</span>
          </span>
        </label>
      ) : <p className="muted small">Nobody has posted availability, so no kickoff time is proposed.</p>}
    </section>
  );
}

function MemberCard({ role, choice, onChange, onSwap, fixed }: {
  role: ProposalRole; choice: Choice | undefined; onChange: (patch: Partial<Choice>) => void; onSwap: (userId: string) => void; fixed: boolean;
}) {
  const { pick } = role;
  if (!pick || !choice) {
    return (
      <section className="card stack">
        <div className="label">{role.role}</div>
        {role.alternates.length > 0 ? (
          <>
            <p className="muted">This role was left open because the people who fit it are already placed in another role. You can put one of them here instead:</p>
            <div className="alt-row">
              {role.alternates.map((alt) => (
                <button key={alt.user.id} className="chip" onClick={() => onSwap(alt.user.id)}><Icon name="swap" size={12} /> {alt.user.name} · {percent(alt.fit)}</button>
              ))}
            </div>
          </>
        ) : (
          <p className="muted">No student currently fits {role.skills.join(', ')} under these constraints. Loosen them in Refine, or post the project so people can find you.</p>
        )}
      </section>
    );
  }
  return (
    <section className={`card member-card${choice.included ? '' : ' excluded'}`}>
      <div className="spread">
        <div className="row-wrap"><span className="label">{role.role}</span>{role.skills.map((s) => <Chip key={s}>{s}</Chip>)}{fixed && <Chip tone="accent">Fixed by you</Chip>}</div>
        <label className="row small"><input type="checkbox" checked={choice.included} onChange={(e) => onChange({ included: e.target.checked })} /> Invite</label>
      </div>
      <div className="member-head">
        <Avatar name={pick.user.name} size={40} />
        <div className="grow">
          <strong>{pick.user.name}</strong>
          <div className="muted small">{pick.user.headline}</div>
        </div>
        <div className="fit"><strong>{percent(pick.fit)}</strong><div className="muted small">fit for role</div></div>
      </div>
      <div className="stack">
        <div className="row-wrap">
          {pick.matched.map((m) => <Chip key={m.skill} tone={m.credit === 1 ? 'good' : 'warn'}>{m.via ? `${m.via} → ${m.skill} · half credit` : m.skill}</Chip>)}
        </div>
        <ul className="reasons">{pick.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      </div>
      <label className="field">
        <span>Intro message · edit before sending</span>
        <textarea className="textarea" rows={3} maxLength={1000} value={choice.message} onChange={(e) => onChange({ message: e.target.value })} />
      </label>
      {role.alternates.length > 0 && (
        <div className="alt-row">
          <span className="muted">Swap for</span>
          {role.alternates.map((alt) => (
            <button key={alt.user.id} className="chip" onClick={() => onSwap(alt.user.id)} title={alt.reasons.join(' · ')}>
              <Icon name="swap" size={12} /> {alt.user.name} · {percent(alt.fit)}
            </button>
          ))}
          {role.alternates.some((alt) => alt.fit > pick.fit) && (
            <span className="muted small">A stronger individual fit can still lose: the team is chosen for the best overall score, including when everyone can meet.</span>
          )}
        </div>
      )}
    </section>
  );
}

/** Steps the workflow has reported so far, newest last. */
function LiveSteps({ steps, compact }: { steps: Step[]; compact?: boolean }) {
  const shown = compact ? steps.slice(-3) : steps;
  return (
    <div className="steps">
      {shown.map((step, i) => (
        <div key={`${step.tool}-${i}`} className="step done">
          <span className="step-dot"><Icon name="check" size={11} /></span>
          <div>
            <div>{step.label}</div>
            {!compact && <div className="muted small">{step.detail}</div>}
          </div>
        </div>
      ))}
      <div className="step running">
        <span className="step-dot"><span className="spinner" /></span>
        <span className="muted">{shown.length ? 'Working' : 'Starting'}</span>
      </div>
    </div>
  );
}

/** What the agent's evaluation found, what it had to assume, and what it could not do. */
function RequirementsCheck({ result }: { result: ProposalResult }) {
  const evaluation: Evaluation | undefined = result.evaluation;
  if (!evaluation) return null;
  const { checks } = evaluation;
  const rows: [string, string, boolean][] = [
    ['Roles filled', `${checks.roles.filled} of ${checks.roles.total}${checks.roles.open.length ? ` · open: ${checks.roles.open.join(', ')}` : ''}`, !checks.roles.open.length],
    ['Skills covered', `${checks.skills.covered} of ${checks.skills.total}${checks.skills.partial.length ? ` · ${checks.skills.partial.length} by a related skill` : ''}${checks.skills.missing.length ? ` · missing: ${checks.skills.missing.join(', ')}` : ''}`, !checks.skills.missing.length],
    ['Shared free time', checks.schedule.sharedSlots ? `${checks.schedule.sharedSlots} slot${checks.schedule.sharedSlots === 1 ? '' : 's'}` : 'none found', checks.schedule.sharedSlots > 0 || checks.schedule.unposted.length > 0],
    ['Your constraints', checks.constraints.ok ? 'all respected' : checks.constraints.violations.join('; '), checks.constraints.ok],
  ];
  return (
    <section className="card stack">
      <div className="spread">
        <h2>Requirements check</h2>
        <Chip tone={evaluation.satisfied ? 'good' : 'warn'}>{evaluation.satisfied ? 'All met' : 'Not fully met'}</Chip>
      </div>
      <div>
        {rows.map(([label, value, ok]) => (
          <div key={label} className="check-row">
            <span className={ok ? 'ok' : 'bad'}>{ok ? <Icon name="check" size={13} /> : '!'}</span>
            <span className="muted">{label}</span>
            <span>{value}</span>
          </div>
        ))}
      </div>
      {result.limitations && result.limitations.length > 0 && (
        <div className="note note-info" style={{ display: 'block' }}>
          <strong>What could not be done</strong>
          <ul className="reasons" style={{ marginTop: 4, color: 'inherit' }}>{result.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
      )}
      {result.assumptions && result.assumptions.length > 0 && (
        <div>
          <div className="label" style={{ marginBottom: 4 }}>Assumed</div>
          <ul className="reasons">{result.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
        </div>
      )}
    </section>
  );
}
