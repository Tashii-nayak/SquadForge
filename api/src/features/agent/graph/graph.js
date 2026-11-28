// The concierge workflow as a LangGraph StateGraph.
//
//   START -> understand -> agent <-> tools -> (evaluate) -> agent ... -> compose -> review
//   review --approve--> execute_approval -> END
//   review --reject---> record_rejection -> END
//   review --refine---> understand (a new version)
//
// `agent` chooses tools (the model, or rules without one). `tools` runs them. `evaluate` checks
// the team whenever it changes. The loop ends when the agent calls finish, when the refinement
// limit is reached, or when the step budget runs out. `review` pauses the graph with interrupt()
// until a human decides; the state is checkpointed in Postgres meanwhile.
import { StateGraph, START, END, Command, interrupt } from '@langchain/langgraph';
import { transaction } from '../../../db/index.js';
import { AppError, badRequest, conflict, unauthorized } from '../../../lib/errors.js';
import { slotLabel } from '../../../lib/kickoff.js';
import { emit } from '../../events/emit.js';
import { usersStore, skillsStore } from '../../users/store.js';
import { projectsStore } from '../../projects/store.js';
import { teamsStore } from '../../teams/store.js';
import { planFromGoal, planRefinement, mergeConstraints, EMPTY_CONSTRAINTS } from '../planner.js';
import { teamScore, slotCounts, FIT_WEIGHTS, TEAM_WEIGHTS } from '../team.js';
import { write } from '../writer.js';
import { agentStore } from '../store.js';
import { agentActions } from '../actions.js';
import { AgentState, LIMITS } from './state.js';
import { makeTools, ToolError } from './tools.js';
import { evaluateTeam, summariseEvaluation } from './evaluate.js';
import { modelDecision, ruleDecision } from './policy.js';
import { llm } from '../llm/index.js';

/** Errors are kept in checkpointed state, so they are stored as plain data and rebuilt by the runner. */
const asUserError = (err) => ({ status: err.status, code: err.code, message: err.message, details: err.details ?? null });

const BLOCKING = new Set(['unfilled_role', 'missing_skill', 'no_shared_slot', 'constraint_violation']);

/** Record a step: returned as a state update, and sent live to the user's open screens. */
async function step(state, config, entry) {
  const record = { ms: 0, ...entry };
  try {
    await transaction((tx) => emit(tx, { type: 'agent.step', actorId: state.userId, watchers: [state.userId], payload: { threadId: config.configurable.thread_id, step: record } }));
  } catch {
    // Progress is a convenience; a failure to announce it must not fail the workflow.
  }
  return record;
}

async function timed(fn) {
  const started = performance.now();
  const value = await fn();
  return { value, ms: Math.round(performance.now() - started) };
}

const compactRequester = (p) => ({ id: p.id, name: p.name, availability: p.availability, interests: p.interests, experienceLevel: p.experienceLevel });

/** Fresh per-version loop state, used when a run starts or a refinement begins. */
const resetLoop = (state) => ({
  evaluationsDone: 0, agentTurns: 0, toolCalls: 0, strategiesTried: [], pendingCalls: [], lastResults: [],
  finishReason: null, decisionModes: [], lastError: null, versionTraceStart: state.trace.length,
});

/** Things the request did not say, which the workflow had to assume. */
function assumptionsFor(plan, requester) {
  const notes = [];
  if (plan.detail?.startsWith('No roles named, using the open roles')) notes.push('No roles were named, so the open roles of your project are used');
  else if (plan.detail?.startsWith('No roles named')) notes.push('No roles were named, so a balanced starter team is suggested');
  if (plan.requirement.domain === 'general') notes.push('No project domain was recognised, so shared interest is not scored');
  if (!requester.availability.length) notes.push('You have not shared your availability, so the schedule cannot be checked against yours');
  return notes;
}

// ---------------------------------------------------------------------------------------------
// Nodes

async function understand(state, config) {
  const refinement = Boolean(state.proposalId);
  const requester = await usersStore.findById(state.userId);
  if (!requester) throw unauthorized('This account no longer exists, sign in again');
  const catalogue = await skillsStore.all();

  let plan;
  let entry;
  let pinLabel = null;
  if (!refinement) {
    const project = state.projectId ? await projectsStore.findById(state.projectId) : null;
    const { value, ms } = await timed(() => planFromGoal({ goal: state.goal, catalogue, projectRoles: project ? project.roles.filter((r) => !r.filled) : [] }));
    plan = value;
    entry = { tool: 'understand', label: 'Understanding your goal', detail: plan.detail, mode: plan.mode, ms };
  } else if (state.pin) {
    // The user fixed a suggested person in a role. Only people this version suggested can be pinned.
    const role = state.team?.roles.find((r) => r.role === state.pin.role);
    const offered = role && [role.pick, ...role.alternates].filter(Boolean).find((m) => m.user.id === state.pin.userId);
    if (!offered) return new Command({ goto: 'review', update: { lastError: asUserError(badRequest('That person was not suggested for this role')), pin: null, instruction: null } });
    const constraints = mergeConstraints(EMPTY_CONSTRAINTS, state.plan.constraints);
    for (const [r, u] of Object.entries(constraints.pins)) if (u === state.pin.userId) delete constraints.pins[r];
    constraints.pins[state.pin.role] = state.pin.userId;
    plan = { ...state.plan, constraints, scope: 'team', mode: 'user', detail: `${offered.user.name} fixed as ${state.pin.role}` };
    pinLabel = `Use ${offered.user.name} as ${state.pin.role}`;
    entry = { tool: 'understand', label: 'Applying your choice', detail: `${offered.user.name} fixed as ${state.pin.role}; the rest of the team is rebuilt around them`, mode: 'user' };
  } else {
    const people = (state.team?.roles ?? []).flatMap((r) => [r.pick, ...r.alternates]).filter(Boolean).map((m) => ({ id: m.user.id, name: m.user.name }));
    const { value, ms } = await timed(() => planRefinement({ instruction: state.instruction, previous: state.plan, people, catalogue }));
    if (!value.understood) {
      const message = value.detail === 'no_change'
        ? 'That is already how this proposal is set up, so nothing would change.'
        : 'I could not find a change in that. Try "more senior", "weekends only", "without <name>", "add a designer" or "more formal".';
      return new Command({ goto: 'review', update: { lastError: asUserError(badRequest(message)), instruction: null } });
    }
    plan = value;
    entry = { tool: 'understand', label: 'Understanding your change', detail: plan.detail, mode: plan.mode, ms };
  }

  // A change to who may be on the team invalidates the candidates found so far; a wording-only
  // change keeps everything.
  const keepTeam = refinement && plan.scope === 'messages';
  const keepPools = refinement && (keepTeam || Boolean(state.pin));
  const loop = resetLoop(state);
  // Routing is by Command only (no static edge out of this node): in LangGraph a Command's goto is
  // added to a node's static edges, so a static edge here would also run on the error paths above.
  return new Command({ goto: 'agent', update: {
    ...loop,
    requester: compactRequester(requester),
    plan,
    assumptions: assumptionsFor(plan, requester),
    pools: keepPools ? state.pools : {},
    team: keepTeam ? state.team : null,
    kickoff: keepTeam ? state.kickoff : null,
    availabilityChecked: keepTeam ? state.availabilityChecked : false,
    teamVersion: state.teamVersion + (keepTeam ? 0 : 1),
    evaluation: keepTeam ? state.evaluation : null,
    pin: null,
    instruction: null,
    decision: null,
    lastInstruction: pinLabel ?? state.lastInstruction,
    trace: [await step(state, config, entry)],
  } });
}

async function agent(state, config) {
  const fresh = state.evaluation && state.evaluatedVersion === state.teamVersion;
  // Hard stops. These are decided by code, not by the model.
  let forced = null;
  if (fresh && !state.evaluation.satisfied && state.evaluationsDone >= LIMITS.maxEvaluations) forced = `Stopped after ${LIMITS.maxEvaluations - 1} refinement rounds`;
  else if (state.agentTurns >= LIMITS.maxAgentTurns || state.toolCalls >= LIMITS.maxToolCalls) forced = 'Stopped at the step budget';
  else if (Date.now() > (config.configurable.deadline ?? Infinity)) forced = 'Stopped at the time budget';
  if (forced) {
    return { pendingCalls: [], finishReason: forced, trace: [await step(state, config, { tool: 'agent', label: 'Deciding the next step', detail: `${forced}; writing the proposal with what was found`, mode: 'code' })] };
  }

  const tools = makeTools({ state: structuredClone(state) });
  const { value: chosen, ms } = await timed(async () => {
    const fromModel = await modelDecision(state, tools).catch(() => null);
    return fromModel ? { ...fromModel, mode: 'llm' } : { ...ruleDecision(state), mode: llmModeFallback() };
  });

  // The model may not stop before anything was searched: finishing with no candidates looked at
  // would be inventing a conclusion.
  let { calls } = chosen;
  let note = '';
  const finishing = calls.some((c) => c.name === 'finish');
  const nothingSearched = !Object.keys(state.pools).length && state.plan.scope !== 'messages';
  if (finishing && nothingSearched) {
    calls = ruleDecision(state).calls;
    note = ' (finish refused: nothing has been searched yet)';
  }
  const finish = calls.find((c) => c.name === 'finish');
  const described = finish ? 'finish' : calls.map((c) => (c.input.role ? `${c.name}(${c.input.role})` : c.name)).join(', ');
  return {
    pendingCalls: finish ? [] : calls,
    finishReason: finish ? finish.input.rationale : null,
    agentTurns: state.agentTurns + 1,
    decisionModes: [...state.decisionModes, chosen.mode],
    trace: [await step(state, config, { tool: 'agent', label: 'Deciding the next step', detail: `${chosen.rationale || 'Next step'} → ${described}${note}`, mode: chosen.mode, ms })],
  };
}
/** Without a model the rules decide by design ('rules'); with one, the rules only stand in for a failed answer. */
const llmModeFallback = () => 'rules';

async function runTools(state, config) {
  const working = structuredClone(state);
  const tools = makeTools({ state: working });
  const entries = [];
  const results = [];
  for (const call of state.pendingCalls) {
    const started = performance.now();
    try {
      const out = await tools[call.name].invoke(call.input);
      results.push({ tool: call.name, ok: true, result: out.summary });
      entries.push({ tool: call.name, label: out.label, detail: out.detail, mode: 'code', ms: Math.round(performance.now() - started) });
    } catch (err) {
      // A failed tool is reported back to the agent, which decides what to do next. It never crashes the run.
      const message = err instanceof ToolError || err?.name === 'ToolInputParsingException' ? err.message : 'The tool failed unexpectedly';
      results.push({ tool: call.name, ok: false, error: message });
      entries.push({ tool: call.name, label: `Could not run ${call.name}`, detail: message, mode: 'code', ms: Math.round(performance.now() - started) });
    }
  }
  const recorded = [];
  for (const e of entries) recorded.push(await step(state, config, e));
  return {
    pools: working.pools,
    team: working.team,
    kickoff: working.kickoff,
    availabilityChecked: working.availabilityChecked,
    teamVersion: working.teamVersion,
    plan: working.plan,
    strategiesTried: working.strategiesTried,
    toolCalls: state.toolCalls + state.pendingCalls.length,
    pendingCalls: [],
    lastResults: results,
    trace: recorded,
  };
}

async function evaluate(state, config) {
  const evaluation = evaluateTeam(state);
  // Only a new team counts as a new evaluation round; re-checking the same team once its
  // availability is known does not use up a refinement.
  const newTeam = state.evaluatedVersion !== state.teamVersion;
  return {
    evaluation,
    evaluatedVersion: state.teamVersion,
    evaluatedWithAvailability: state.availabilityChecked,
    evaluationsDone: state.evaluationsDone + (newTeam ? 1 : 0),
    trace: [await step(state, config, { tool: 'evaluate', label: 'Checking the team against your requirements', detail: summariseEvaluation(evaluation), mode: 'code' })],
  };
}

/** Build the proposal (same shape the app has always used, plus the agent's findings) and save it. */
async function compose(state, config) {
  const { plan, requester } = state;
  const { requirement, constraints } = plan;
  const pools = state.pools;
  const candidate = (id) => Object.values(pools).flatMap((p) => p.candidates).find((c) => c.id === id);

  // Make sure there is a team and an evaluation to report, even when the agent stopped early.
  let team = state.team;
  let kickoff = state.kickoff;
  let stateForEvaluation = state;
  if (!team && Object.keys(pools).length) {
    // Candidates were found but no team was built: build it here, with the same code the tool uses.
    const working = structuredClone(state);
    const tools = makeTools({ state: working });
    await tools.match_team.invoke({});
    await tools.check_availability.invoke({});
    ({ team, kickoff } = working);
    stateForEvaluation = working;
  }
  if (!team) {
    const empty = teamScore(requirement.roles.map(() => null), requester, requirement.roles, { weekendsOnly: constraints.weekendsOnly });
    team = { roles: requirement.roles.map((r) => ({ ...r, pick: null, alternates: [] })), team: empty, considered: 0, breadth: 0 };
  }
  const evaluation = stateForEvaluation === state && state.evaluation && state.evaluatedVersion === state.teamVersion
    ? state.evaluation
    : evaluateTeam({ ...stateForEvaluation, team, kickoff });

  const picks = team.roles.filter((r) => r.pick);
  const calendars = [requester.availability, ...picks.map((r) => candidate(r.pick.user.id)?.availability ?? [])];

  const limitations = evaluation.issues.filter((i) => BLOCKING.has(i.code) || !evaluation.satisfied).map((i) => i.message);
  // Near the end of the time budget the messages come from templates rather than waiting on the model.
  const lowOnTime = Date.now() > (config.configurable.deadline ?? Infinity) - 15_000;
  const written = await timed(() => write({
    allowModel: !lowOnTime,
    requester: { id: requester.id, name: requester.name },
    goal: state.goal,
    domain: requirement.domain,
    recipients: picks.map((r) => ({ userId: r.pick.user.id, name: r.pick.user.name, role: r.role, skills: [...new Set(r.pick.matched.map((m) => m.via ?? m.skill))] })),
    tone: constraints.tone,
    kickoff: kickoff?.forAll ? kickoff : null,
  }));
  const composeEntry = await step(state, config, {
    tool: 'compose', label: 'Drafting messages and a role split', mode: written.value.mode, ms: written.ms,
    detail: `${written.value.drafts.size} ${constraints.tone} draft${written.value.drafts.size === 1 ? '' : 's'}, roles for ${written.value.roleSplit.length} people${limitations.length ? `; ${limitations.length} limitation${limitations.length === 1 ? '' : 's'} noted` : ''}`,
  });

  const result = {
    requirement,
    constraints,
    roles: team.roles.map((r) => ({ ...r, pick: r.pick && { ...r.pick, draft: written.value.drafts.get(r.pick.user.id) } })),
    team: { ...team.team, slotCounts: slotCounts(calendars), people: calendars.length, posted: calendars.filter((c) => c.length).length, considered: team.considered },
    kickoff: kickoff ? { ...kickoff, label: slotLabel(kickoff) } : null,
    roleSplit: written.value.roleSplit,
    nextSteps: written.value.nextSteps,
    weights: { fit: FIT_WEIGHTS, team: TEAM_WEIGHTS },
    evaluation,
    limitations,
    assumptions: state.assumptions,
    agent: {
      model: state.decisionModes.includes('llm') ? llm.description : null,
      decidedBy: state.decisionModes.includes('llm') ? (state.decisionModes.includes('rules') ? 'mixed' : 'llm') : 'rules',
      turns: state.agentTurns,
      toolCalls: state.toolCalls,
      refinementRounds: Math.max(0, state.evaluationsDone - 1),
      stopReason: state.finishReason,
    },
  };
  const steps = [...state.trace.slice(state.versionTraceStart), composeEntry];
  result.llmUsed = steps.some((s) => s.mode === 'llm');

  const threadId = config.configurable.thread_id;
  const { proposalId, rootId, version } = await transaction(async (tx) => {
    if (state.proposalId) {
      // A refinement replaces the waiting version. The conditional update means a version that was
      // decided meanwhile cannot be replaced.
      const superseded = await agentStore.decide(state.proposalId, state.userId, 'superseded', tx);
      if (!superseded) throw conflict('This proposal was already decided or replaced by a newer version');
    }
    const id = await agentStore.create({
      userId: state.userId,
      projectId: state.projectId,
      rootId: state.rootId,
      version: state.version + 1,
      goal: state.goal,
      instruction: state.version ? describeRefinement(state) : null,
      result,
      steps,
      threadId,
    }, tx);
    // Where the thread is paused is recorded by the runner after this step is checkpointed, so a
    // run that is cut off here can never point the thread at a version its state does not know.
    return { proposalId: id, rootId: state.rootId ?? id, version: state.version + 1 };
  });
  return { proposalId, rootId, version, team, evaluation, trace: [composeEntry] };
}

const describeRefinement = (state) => state.lastInstruction ?? 'Refined';

/** Human-in-the-loop: pause until the user approves, rejects or asks for a change. */
async function review(state) {
  const decision = interrupt({ type: 'proposal_ready', proposalId: state.proposalId, version: state.version });
  if (decision?.action === 'approve') return new Command({ goto: 'execute_approval', update: { decision, lastError: null } });
  if (decision?.action === 'reject') return new Command({ goto: 'record_rejection', update: { decision, lastError: null } });
  if (decision?.action === 'refine') {
    return new Command({
      goto: 'understand',
      update: { decision, lastError: null, instruction: decision.instruction ?? null, pin: decision.pin ?? null, lastInstruction: decision.instruction ?? null },
    });
  }
  return new Command({ goto: 'review', update: { lastError: asUserError(badRequest('Unknown decision')) } });
}

/** Runs the existing approval logic, unchanged. Reached only from review, so only after a human decision. */
async function executeApproval(state, config) {
  const { picks, projectTitle, includeKickoff } = state.decision;
  try {
    const result = await agentActions.approve(state.userId, state.proposalId, { picks, projectTitle, includeKickoff });
    return new Command({ goto: END, update: { outcome: { kind: 'approved', result }, trace: [await step(state, config, { tool: 'approve', label: 'Approved by you', detail: `${result.invitesSent} invite${result.invitesSent === 1 ? '' : 's'} sent`, mode: 'user' })] } });
  } catch (err) {
    // An invalid approval (wrong person, closed project) leaves the proposal waiting, unchanged.
    if (err instanceof AppError && err.status < 500) return new Command({ goto: 'review', update: { lastError: asUserError(err), decision: null } });
    throw err;
  }
}

async function recordRejection(state, config) {
  await agentActions.reject(state.userId, state.proposalId).catch((err) => {
    if (!(err instanceof AppError)) throw err;
  });
  return { outcome: { kind: 'rejected' }, trace: [await step(state, config, { tool: 'reject', label: 'Rejected by you', detail: 'Nothing was sent', mode: 'user' })] };
}

// ---------------------------------------------------------------------------------------------
// Routing

const routeAfterAgent = (state) => (state.pendingCalls.length ? 'tools' : 'compose');
const routeAfterTools = (state) => {
  if (!state.team) return 'agent';
  const teamChanged = state.teamVersion !== state.evaluatedVersion;
  const availabilityNew = state.availabilityChecked && !state.evaluatedWithAvailability;
  return teamChanged || availabilityNew ? 'evaluate' : 'agent';
};

export function buildGraph(checkpointer) {
  return new StateGraph(AgentState)
    // understand, review and execute_approval route themselves with Command, so they have no static edges out.
    .addNode('understand', understand, { ends: ['agent', 'review'] })
    .addNode('agent', agent)
    .addNode('tools', runTools)
    .addNode('evaluate', evaluate)
    .addNode('compose', compose)
    .addNode('review', review, { ends: ['execute_approval', 'record_rejection', 'understand', 'review'] })
    .addNode('execute_approval', executeApproval, { ends: ['review', END] })
    .addNode('record_rejection', recordRejection)
    .addEdge(START, 'understand')
    .addConditionalEdges('agent', routeAfterAgent, ['tools', 'compose'])
    .addConditionalEdges('tools', routeAfterTools, ['evaluate', 'agent'])
    .addEdge('evaluate', 'agent')
    .addEdge('compose', 'review')
    .addEdge('record_rejection', END)
    .compile({ checkpointer });
}
