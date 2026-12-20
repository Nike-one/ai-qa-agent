import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { apiKey } from './keys.ts';

const NAMES = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'] as const;
const saved = NAMES.map((name) => process.env[name]);

// Start every test without keys, so a failing assertion can never print a real one.
beforeEach(() => {
  for (const name of NAMES) delete process.env[name];
});

afterEach(() => {
  NAMES.forEach((name, i) => {
    if (saved[i] === undefined) delete process.env[name];
    else process.env[name] = saved[i];
  });
});

test('returns each provider its own key', () => {
  process.env.ANTHROPIC_API_KEY = 'fake-anthropic';
  process.env.OPENAI_API_KEY = 'fake-openai';
  assert.equal(apiKey('anthropic'), 'fake-anthropic');
  assert.equal(apiKey('openai'), 'fake-openai');
});

test('a missing key gives an error that names the variable and the fix', () => {
  assert.throws(() => apiKey('anthropic'), /^Error: ANTHROPIC_API_KEY is not set\. .*\.env\.example/);
  assert.throws(() => apiKey('openai'), /^Error: OPENAI_API_KEY is not set\. .*\.env\.example/);
});

test('an empty or blank key counts as missing', () => {
  for (const blank of ['', '  \n']) {
    process.env.ANTHROPIC_API_KEY = blank;
    assert.throws(() => apiKey('anthropic'), /ANTHROPIC_API_KEY is not set/);
  }
});

test('one provider works without the other key', () => {
  process.env.OPENAI_API_KEY = 'fake-openai';
  assert.equal(apiKey('openai'), 'fake-openai');
});
