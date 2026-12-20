// LLM API keys come only from env vars: Codespaces or Actions secrets, or .env through docker compose.

const KEY_NAMES = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
} as const;

export type Provider = keyof typeof KEY_NAMES;

// Call it when the key is needed, so running one model does not require the other's key.
export function apiKey(provider: Provider): string {
  const name = KEY_NAMES[provider];
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `${name} is not set. Add it as a Codespaces or Actions secret, or in .env for local runs (see .env.example).`,
    );
  }
  return value;
}
