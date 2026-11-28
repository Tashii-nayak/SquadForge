// The shared, typed state of one concierge workflow thread. Every node reads it and returns a
// partial update. It is checkpointed after every step, so a thread paused for approval can be
// resumed later, by any API instance, exactly where it stopped.
import { Annotation } from '@langchain/langgraph';

const last = (defaultValue) => Annotation({ reducer: (_, next) => next, default: defaultValue });

export const AgentState = Annotation.Root({
  // Who and what. Set when the thread starts; never changed by the model.
  userId: Annotation(),
  projectId: last(() => null),
  goal: Annotation(),
  /** Compact requester profile: { id, name, availability, interests, experienceLevel } */
  requester: last(() => null),
  /** People who may never be suggested: the requester and anyone already on the project's team. */
  baseExcludeIds: last(() => []),

  // A refinement asked for by the user (cleared once understood).
  instruction: last(() => null),
  pin: last(() => null),
  /** The last refinement instruction, kept to label the version it produced. */
  lastInstruction: last(() => null),

  /** { requirement: { domain, roles }, constraints, scope, mode, detail } */
  plan: last(() => null),
  /** Things the agent had to assume because the request did not say. Shown on the proposal. */
  assumptions: last(() => []),

  /** role -> { skills, candidates: [compact profiles], searches: [descriptions] } */
  pools: last(() => ({})),
  /** The current best team: { roles: [{ role, skills, pick, alternates }], team, considered, breadth } */
  team: last(() => null),
  kickoff: last(() => null),
  availabilityChecked: last(() => false),
  /** Incremented whenever the team changes, so the evaluator knows when to run. */
  teamVersion: last(() => 0),
  evaluatedVersion: last(() => -1),
  /** Whether the latest evaluation already included the availability check. */
  evaluatedWithAvailability: last(() => false),
  /** The latest structured evaluation (see evaluate.js). */
  evaluation: last(() => null),

  // Loop control for the current version.
  evaluationsDone: last(() => 0),
  agentTurns: last(() => 0),
  toolCalls: last(() => 0),
  strategiesTried: last(() => []),
  /** Tool calls chosen by the agent and not yet executed: [{ name, input }] */
  pendingCalls: last(() => []),
  /** Short summaries of the last tool results, for the agent's next decision. */
  lastResults: last(() => []),
  finishReason: last(() => null),
  decisionModes: last(() => []),

  /** Every step taken, in order. Append-only. */
  trace: Annotation({ reducer: (all, more) => all.concat(more), default: () => [] }),
  /** Where the current version's steps start in `trace`. */
  versionTraceStart: last(() => 0),

  // The proposal currently waiting for a decision.
  proposalId: last(() => null),
  rootId: last(() => null),
  version: last(() => 0),

  /** The human's answer at the approval step: { action: 'approve' | 'reject' | 'refine', ... } */
  decision: last(() => null),

  /** A user error to report on this request (bad refinement, invalid approval) while staying paused. */
  lastError: last(() => null),
  /** How the thread ended: { kind: 'approved', result } | { kind: 'rejected' } */
  outcome: last(() => null),
});

/** Budgets. The refinement limit is the user's requirement: at most two rounds after the first attempt. */
export const LIMITS = Object.freeze({
  maxEvaluations: 3,
  maxAgentTurns: 10,
  maxToolCalls: 16,
  maxCallsPerTurn: 4,
  poolCap: 60,
});
