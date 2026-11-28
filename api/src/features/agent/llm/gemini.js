// Gemini, through the official Google Gen AI SDK (@google/genai).
// Same two calls as the Claude provider: a typed JSON answer, and a choice of tools.
import { GoogleGenAI, FunctionCallingConfigMode } from '@google/genai';
import { z } from 'zod';
import { config } from '../../../config.js';
import { logger } from '../../../lib/logger.js';

let client;
const getClient = () => {
  client ??= new GoogleGenAI({ apiKey: config.llm.geminiKey });
  return client;
};

/** Gemini takes plain JSON Schema; the `$schema` marker zod adds is not part of it. */
function plainSchema(schema) {
  const { $schema, ...rest } = schema;
  return rest;
}

export const geminiProvider = {
  name: 'gemini',
  model: () => config.llm.geminiModel,

  async structured({ name, system, prompt, schema }) {
    try {
      const response = await getClient().models.generateContent({
        model: config.llm.geminiModel,
        contents: prompt,
        config: {
          systemInstruction: system,
          responseMimeType: 'application/json',
          responseJsonSchema: plainSchema(z.toJSONSchema(schema)),
          maxOutputTokens: 4000,
          abortSignal: AbortSignal.timeout(config.llm.timeoutMs),
        },
      });
      // The answer is checked against the same zod schema; anything that does not match is discarded.
      const parsed = schema.safeParse(JSON.parse(response.text ?? ''));
      if (!parsed.success) {
        logger.warn('llm_unusable_answer', { provider: 'gemini', name });
        return null;
      }
      return parsed.data;
    } catch (err) {
      logger.warn('llm_call_failed', { provider: 'gemini', name, error: err.message });
      return null;
    }
  },

  async decide({ system, prompt, tools }) {
    try {
      const response = await getClient().models.generateContent({
        model: config.llm.geminiModel,
        contents: prompt,
        config: {
          systemInstruction: system,
          tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: plainSchema(t.input_schema) })) }],
          // ANY: the model must answer with at least one function call (finish is one of them).
          toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.ANY } },
          maxOutputTokens: 4000,
          abortSignal: AbortSignal.timeout(config.llm.timeoutMs),
        },
      });
      const calls = (response.functionCalls ?? []).map((c) => ({ name: c.name, input: c.args ?? {} }));
      if (!calls.length) {
        logger.warn('llm_unusable_decision', { provider: 'gemini' });
        return null;
      }
      return { calls, text: '' };
    } catch (err) {
      logger.warn('llm_decision_failed', { provider: 'gemini', error: err.message });
      return null;
    }
  },
};
