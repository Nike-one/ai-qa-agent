// One LLM call: prompt in, text out. LLM_PROVIDER picks the model, so both run through the same code.

import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { apiKey, type Provider } from '../keys.ts';

const ANTHROPIC_MODEL = 'claude-haiku-5-5';
const OPENAI_MODEL = 'gpt-6-luna';
const MAX_OUTPUT_TOKENS = 16_000;
const MAX_RETRIES = 1;
// Per attempt, so a call that times out twice takes about two minutes.
const TIMEOUT_MS = 60_000;

// model is the one the API says it used, not the one we asked for.
export type Completion = { text: string; model: string };

type Reply = Completion & { inputTokens?: number; outputTokens?: number; stop: string };

export async function complete(
  prompt: string,
  // Env values are unchecked at compile time; the final else below rejects bad ones.
  provider: Provider = process.env.LLM_PROVIDER as Provider,
  maxOutputTokens: number = MAX_OUTPUT_TOKENS,
  timeoutMs: number = TIMEOUT_MS,
): Promise<Completion> {
  const started = performance.now();
  let reply: Reply;

  if (provider === 'anthropic') {
    reply = await askAnthropic(prompt, maxOutputTokens, timeoutMs);
  } else if (provider === 'openai') {
    reply = await askOpenAI(prompt, maxOutputTokens, timeoutMs);
  } else {
    throw new Error(
      `LLM provider must be "anthropic" or "openai", got ${JSON.stringify(provider)}. Check LLM_PROVIDER.`,
    );
  }

  // stderr keeps stdout for the reply. Never log the prompt or the key.
  const ms = Math.round(performance.now() - started);
  console.error(
    `[llm] provider=${provider} model=${reply.model} input_tokens=${reply.inputTokens} output_tokens=${reply.outputTokens} time_ms=${ms}`,
  );

  // A cut-off or empty reply must not reach the caller as if it were a full one.
  if (reply.stop !== 'end_turn' && reply.stop !== 'completed') {
    throw new Error(`${provider} reply is incomplete (${reply.stop})`);
  }
  if (!reply.text.trim()) throw new Error(`${provider} returned an empty reply`);
  return { text: reply.text, model: reply.model };
}

async function askAnthropic(prompt: string, maxOutputTokens: number, timeout: number): Promise<Reply> {
  const client = new Anthropic({ apiKey: apiKey('anthropic'), timeout, maxRetries: MAX_RETRIES });
  const message = await client.messages.create({
    model: ANTHROPIC_MODEL,
    max_tokens: maxOutputTokens,
    messages: [{ role: 'user', content: prompt }],
  });
  return {
    model: message.model,
    text: message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    stop: message.stop_reason ?? 'unknown',
  };
}

async function askOpenAI(prompt: string, maxOutputTokens: number, timeout: number): Promise<Reply> {
  const client = new OpenAI({ apiKey: apiKey('openai'), timeout, maxRetries: MAX_RETRIES });
  const response = await client.responses.create({
    model: OPENAI_MODEL,
    max_output_tokens: maxOutputTokens,
    input: prompt,
  });
  return {
    model: response.model,
    text: response.output_text,
    inputTokens: response.usage?.input_tokens,
    outputTokens: response.usage?.output_tokens,
    stop: response.incomplete_details?.reason ?? response.status ?? 'unknown',
  };
}
