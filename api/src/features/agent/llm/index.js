// The only entry point to a language model. Everything else calls `llm.structured(...)` (a typed
// answer) or `llm.decide(...)` (the agent choosing tools). Which model answers is configuration:
//
//   LLM_PROVIDER=auto (default)  Claude if ANTHROPIC_API_KEY is set, else Gemini if GEMINI_API_KEY is set
//   LLM_PROVIDER=anthropic | gemini | none
//
// With no provider, or when a call fails, times out, is refused or returns something unusable, the
// caller gets `null` and uses its rule-based fallback, so the app works with no key at all.
import { config } from '../../../config.js';
import { anthropicProvider } from './anthropic.js';
import { geminiProvider } from './gemini.js';

function activeProvider() {
  const { provider, anthropicKey, geminiKey } = config.llm;
  if (provider === 'none') return null;
  if (provider === 'anthropic') return anthropicKey ? anthropicProvider : null;
  if (provider === 'gemini') return geminiKey ? geminiProvider : null;
  if (anthropicKey) return anthropicProvider;
  if (geminiKey) return geminiProvider;
  return null;
}

/** Test seam: replace the implementation to simulate LLM answers or failures. */
let override = null;
export function setLlmOverride(fn) {
  override = fn;
}

/** Test seam for the agent's tool choices: fn({ system, prompt, tools }) -> { calls, text } | null. */
let decisionOverride = null;
export function setDecisionOverride(fn) {
  decisionOverride = fn;
}

export const llm = {
  /** e.g. "gemini (gemini-3.8-flash)", or null when no model is configured. */
  get description() {
    const p = activeProvider();
    return p ? `${p.name} (${p.model()})` : null;
  },

  get enabled() {
    return Boolean(override || activeProvider());
  },

  /** Whether the agent's next step can be chosen by a model (otherwise a rule-based policy chooses). */
  get canDecide() {
    return Boolean(decisionOverride || activeProvider());
  },

  /**
   * Ask for an answer that matches `schema` (a zod object).
   * @returns the parsed object, or null if no model is available or its answer is unusable.
   */
  async structured(request) {
    if (override) return override(request);
    const provider = activeProvider();
    return provider ? provider.structured(request) : null;
  },

  /**
   * Let the model choose which tools to call next.
   * @param tools [{ name, description, input_schema }] JSON Schema tool definitions
   * @returns { calls: [{ name, input }], text } or null. Inputs are NOT validated here; the caller
   *          validates each one against its zod schema before anything runs.
   */
  async decide(request) {
    if (decisionOverride) return decisionOverride(request);
    const provider = activeProvider();
    return provider ? provider.decide(request) : null;
  },
};
