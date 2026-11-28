// Claude, through the official Anthropic SDK.
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { config } from '../../../config.js';
import { logger } from '../../../lib/logger.js';

let client;
const getClient = () => {
  client ??= new Anthropic({ apiKey: config.llm.anthropicKey, timeout: config.llm.timeoutMs, maxRetries: 1 });
  return client;
};

export const anthropicProvider = {
  name: 'anthropic',
  model: () => config.llm.model,

  async structured({ name, system, prompt, schema }) {
    try {
      const response = await getClient().messages.parse({
        model: config.llm.model,
        max_tokens: 4000,
        system,
        messages: [{ role: 'user', content: prompt }],
        // These are short, well-specified tasks: low effort keeps them fast and cheap.
        output_config: { effort: 'low', format: zodOutputFormat(schema) },
      });
      if (response.stop_reason !== 'end_turn' || !response.parsed_output) {
        logger.warn('llm_unusable_answer', { provider: 'anthropic', name, stopReason: response.stop_reason });
        return null;
      }
      return response.parsed_output;
    } catch (err) {
      logger.warn('llm_call_failed', { provider: 'anthropic', name, error: err.message });
      return null;
    }
  },

  async decide({ system, prompt, tools }) {
    try {
      const response = await getClient().beta.messages.create({
        model: config.llm.model,
        max_tokens: 4000,
        system,
        messages: [{ role: 'user', content: prompt }],
        tools,
        // Forced tool use is not available on current models; the system prompt asks for a tool call.
        tool_choice: { type: 'auto' },
        output_config: { effort: 'medium' },
        // If a safety classifier declines, the API retries on a fallback model inside the same call.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });
      if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') {
        logger.warn('llm_unusable_decision', { provider: 'anthropic', stopReason: response.stop_reason });
        return null;
      }
      const calls = response.content.filter((b) => b.type === 'tool_use').map((b) => ({ name: b.name, input: b.input }));
      const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
      return { calls, text };
    } catch (err) {
      logger.warn('llm_decision_failed', { provider: 'anthropic', error: err.message });
      return null;
    }
  },
};
