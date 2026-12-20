import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { complete } from './client.ts';

const NAMES = [
  'LLM_PROVIDER',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_BASE_URL',
  'OPENAI_BASE_URL',
] as const;
const saved = NAMES.map((name) => process.env[name]);

// Both SDKs are pointed at this local server, so no test makes a real call.
let server: Server;
let paths: string[];
let bodies: Record<string, unknown>[];
let respond: (res: ServerResponse, attempt: number) => void;
let logs: string[];

beforeEach(async () => {
  paths = [];
  bodies = [];
  logs = [];
  respond = (res) => send(res, 500, {});
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    paths.push(req.url ?? '');
    bodies.push(JSON.parse(body));
    respond(res, paths.length);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_BASE_URL = url;
  process.env.OPENAI_BASE_URL = `${url}/v1`;
  process.env.ANTHROPIC_API_KEY = 'fake-anthropic';
  process.env.OPENAI_API_KEY = 'fake-openai';
  delete process.env.LLM_PROVIDER;
  mock.method(console, 'error', (line: string) => logs.push(line));
});

afterEach(async () => {
  mock.restoreAll();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  NAMES.forEach((name, i) => {
    if (saved[i] === undefined) delete process.env[name];
    else process.env[name] = saved[i];
  });
});

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function anthropicReply(text: string, stop_reason = 'end_turn') {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [{ type: 'text', text }],
    stop_reason,
    usage: { input_tokens: 11, output_tokens: 7 },
  };
}

function openaiReply(text: string, reason?: string) {
  return {
    id: 'resp_1',
    object: 'response',
    model: 'gpt-6-luna',
    status: reason ? 'incomplete' : 'completed',
    incomplete_details: reason ? { reason } : null,
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }],
    usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 },
  };
}

test('LLM_PROVIDER=anthropic calls Haiku and logs tokens and time', async () => {
  process.env.LLM_PROVIDER = 'anthropic';
  respond = (res) => send(res, 200, anthropicReply('hi from haiku'));
  assert.deepEqual(await complete('secret prompt'), { text: 'hi from haiku', model: 'claude-haiku-5-5' });
  assert.deepEqual(paths, ['/v1/messages']);
  assert.match(logs.join('\n'), /^\[llm\] provider=anthropic model=claude-haiku-5-5 input_tokens=11 output_tokens=7 time_ms=\d+$/);
});

test('LLM_PROVIDER=openai calls Luna and logs tokens and time', async () => {
  process.env.LLM_PROVIDER = 'openai';
  respond = (res) => send(res, 200, openaiReply('hi from luna'));
  assert.deepEqual(await complete('secret prompt'), { text: 'hi from luna', model: 'gpt-6-luna' });
  assert.deepEqual(paths, ['/v1/responses']);
  assert.match(logs.join('\n'), /^\[llm\] provider=openai model=gpt-6-luna input_tokens=12 output_tokens=8 time_ms=\d+$/);
});

test('the provider argument wins over LLM_PROVIDER', async () => {
  process.env.LLM_PROVIDER = 'anthropic';
  respond = (res) => send(res, 200, openaiReply('luna'));
  assert.equal((await complete('hi', 'openai')).text, 'luna');
});

test('a wrong LLM_PROVIDER is an error and makes no call', async () => {
  process.env.LLM_PROVIDER = 'opnai';
  await assert.rejects(complete('hi'), /must be "anthropic" or "openai", got "opnai"\. Check LLM_PROVIDER/);
  assert.equal(paths.length, 0);
});

test('an empty LLM_PROVIDER is an error and makes no call', async () => {
  process.env.LLM_PROVIDER = '';
  await assert.rejects(complete('hi'), /must be "anthropic" or "openai", got ""\. Check LLM_PROVIDER/);
  assert.equal(paths.length, 0);
});

test('a missing LLM_PROVIDER is an error and makes no call', async () => {
  await assert.rejects(complete('hi'), /must be "anthropic" or "openai", got undefined\. Check LLM_PROVIDER/);
  assert.equal(paths.length, 0);
});

for (const [provider, reply] of [['anthropic', anthropicReply], ['openai', openaiReply]] as const) {
  test(`${provider}: one failure is retried`, async () => {
    respond = (res, attempt) => (attempt === 1 ? send(res, 500, {}) : send(res, 200, reply('ok')));
    assert.equal((await complete('hi', provider)).text, 'ok');
    assert.equal(paths.length, 2);
  });

  test(`${provider}: gives up after one retry`, async () => {
    await assert.rejects(complete('hi', provider), /500/);
    assert.equal(paths.length, 2);
  });

  test(`${provider}: a hanging server times out`, async () => {
    respond = () => {};
    await assert.rejects(complete('hi', provider, undefined, 100), /timed out/i);
    assert.equal(paths.length, 2);
  });

  test(`${provider}: an empty reply is an error`, async () => {
    respond = (res) => send(res, 200, reply(' \n'));
    await assert.rejects(complete('hi', provider), /returned an empty reply/);
  });
}

test('output tokens default to 16000 and can be set per call', async () => {
  respond = (res) => send(res, 200, anthropicReply('ok'));
  await complete('hi', 'anthropic');
  await complete('hi', 'anthropic', 500);
  assert.deepEqual(bodies.map((body) => body.max_tokens), [16_000, 500]);

  bodies = [];
  respond = (res) => send(res, 200, openaiReply('ok'));
  await complete('hi', 'openai');
  await complete('hi', 'openai', 500);
  assert.deepEqual(bodies.map((body) => body.max_output_tokens), [16_000, 500]);
});

test('a cut-off reply is an error', async () => {
  respond = (res) => send(res, 200, anthropicReply('half', 'max_tokens'));
  await assert.rejects(complete('hi', 'anthropic'), /incomplete \(max_tokens\)/);
  respond = (res) => send(res, 200, openaiReply('half', 'max_output_tokens'));
  await assert.rejects(complete('hi', 'openai'), /incomplete \(max_output_tokens\)/);
});
