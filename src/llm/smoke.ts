// Real (paid) calls: one small prompt to each provider.
//
//   npm run smoke:llm

import { complete } from './client.ts';

const PROMPT = 'Say hello in one short sentence.';
const MAX_OUTPUT_TOKENS = 500;

for (const provider of ['anthropic', 'openai'] as const) {
  try {
    const { text, model } = await complete(PROMPT, provider, MAX_OUTPUT_TOKENS);
    console.log(`${provider} (${model}): ${text}`);
  } catch (err) {
    // Keep going, so one broken provider does not hide the other's result.
    console.error(`${provider} failed: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  }
}
