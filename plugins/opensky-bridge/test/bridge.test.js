import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Bridge } from '../src/bridge.js';
import { createHandlers } from '../src/index.js';
import { authorized, loadToken } from '../src/token.js';

const logger = { info() {}, warn() {}, error() {} };
const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';
const TOKEN = 'dsh-0123456789abcdef';

let dir;
before(async () => { dir = await mkdtemp(join(tmpdir(), 'opensky-bridge-')); });
after(() => rm(dir, { recursive: true, force: true }));

class FakeStore {
  constructor(path) { this.path = path; }
  async saveImages(images) {
    await writeFile(this.path, images[0].data, { flag: 'wx' }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    return [{ attachmentId: 'sha256:test' }];
  }
  imageHostPath() { return this.path; }
}

function fakeLlm(respond, info = {}) {
  const calls = [];
  return {
    calls,
    listProviders: () => [{ id: 'claude' }, { id: 'claude/team' }, { id: 'broken' }, { id: 'antigravity-cli' }],
    async listModels(provider) {
      if (provider === 'broken') throw new Error('offline');
      return [
        { provider, id: 'sees', name: 'Sees', inputModalities: ['text', 'image'] },
        { provider, id: 'blind', name: 'Blind', inputModalities: ['text'] },
      ];
    },
    async prepareCall(route, _signal, configure) {
      const config = { ...configure({}, info), ...route };
      return {
        config,
        async *stream(options) {
          calls.push(options);
          yield* respond(options);
        },
      };
    },
  };
}

const setup = (respond, { info, config = { reasoningEffort: 'low' }, store = new FakeStore(join(dir, 'unused')) } = {}) => {
  const llm = fakeLlm(respond, info);
  return { llm, bridge: new Bridge({ llm, attachments: store, logger, config }) };
};

const say = (text, reason = { kind: 'stop' }) => async function* () {
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'finish', reason };
};

const user = content => ({ role: 'user', content });
const exists = path => access(path).then(() => true, () => false);

test('a tool call round trip keeps the reasoning state the client drops', async () => {
  let turn = 0;
  const { llm, bridge } = setup(async function* () {
    turn += 1;
    if (turn > 1) return yield* say('Done')();
    yield { type: 'reasoning-delta', index: 0, text: 'hmm' };
    yield { type: 'tool-call-delta', index: 1, id: 'c1', name: 'desktop', argumentsDelta: '{"steps"' };
    yield { type: 'tool-call-delta', index: 1, id: 'c1', argumentsDelta: ':[]}' };
    yield { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { response: 'signed' } };
  });
  const tools = [{ type: 'function', function: { name: 'desktop', description: 'act', parameters: { type: 'object' } } }];
  const first = await bridge.complete({ model: 'claude/sees', tools, messages: [{ role: 'system', content: 'Rules' }, user('go')] });
  assert.equal(first.finishReason, 'tool_calls');
  assert.deepEqual(first.toolCalls, [{ id: 'c1', type: 'function', function: { name: 'desktop', arguments: '{"steps":[]}' } }]);

  const history = [user('go'), { role: 'assistant', content: null, tool_calls: first.toolCalls }, { role: 'tool', tool_call_id: 'c1', content: 'Executed' }];
  await bridge.complete({ model: 'claude/sees', tools, messages: history });
  await bridge.complete({ model: 'claude/team/sees', tools, messages: history });

  const [opening, same, other] = llm.calls;
  assert.equal(opening.system, 'Rules');
  assert.equal(opening.tools[0].name, 'desktop');
  assert.deepEqual(same.messages[1].source.replayState, { response: 'signed' });
  assert.equal(same.messages[1].content[0].type, 'reasoning');
  assert.equal(same.messages[2].toolCallId, 'c1');
  assert.deepEqual([other.provider, other.model], ['claude/team', 'sees']);
  assert.equal(other.messages[1].source.replayState, undefined);
  assert.deepEqual(other.messages[1].content.map(block => block.type), ['tool-call']);
});

test('screenshots leave the attachment store after the request, unless they were already there', async () => {
  const request = { model: 'claude/sees', messages: [user([{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: PIXEL } }])] };
  const fresh = join(dir, 'fresh');
  let duringCall;
  const lent = setup(async function* () {
    duringCall = await exists(fresh);
    yield* say('ok')();
  }, { store: new FakeStore(fresh) });
  await Promise.all([lent.bridge.complete(request), lent.bridge.complete(request)]);
  assert.equal(duringCall, true);
  assert.equal(await exists(fresh), false);

  const failing = setup(say('', { kind: 'error', failure: { code: 'SERVER', message: 'down' } }), { store: new FakeStore(fresh) });
  await assert.rejects(failing.bridge.complete(request));
  assert.equal(await exists(fresh), false);

  const kept = join(dir, 'kept');
  await writeFile(kept, 'from a conversation');
  await delay(20);
  await setup(say('ok'), { store: new FakeStore(kept) }).bridge.complete(request);
  assert.equal(await exists(kept), true);
});

test('only image-capable models are listed, and one broken provider does not hide the rest', async () => {
  const ids = async config => (await setup(say(''), { config }).bridge.listModels()).map(({ id }) => id);
  assert.deepEqual(await ids({}), ['claude/sees', 'claude/team/sees']);
  assert.deepEqual(await ids({ providers: ['claude'] }), ['claude/sees']);
});

test('Antigravity is never served, even when the config asks for it', async () => {
  const { bridge } = setup(say('ok'), { config: { reasoningEffort: 'low', providers: ['antigravity-cli'] } });
  assert.deepEqual(await bridge.listModels(), []);
  await assert.rejects(bridge.complete({ model: 'antigravity-cli/sees', messages: [user('hi')] }), { status: 404 });
});

test('call controls respect what the model offers', async () => {
  const info = { defaultMaxTokens: 8000, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } };
  for (const [body, expected, model] of [
    [{ max_tokens: 300 }, { reasoningEffort: 'low', maxTokens: 4096 }, info],
    [{ max_tokens: 90000, reasoning_effort: 'high' }, { reasoningEffort: 'high', maxTokens: 8000 }, info],
    [{ reasoning_effort: 'extreme' }, { reasoningEffort: 'low', maxTokens: undefined }, info],
    [{ max_tokens: 300 }, { reasoningEffort: undefined, maxTokens: undefined }, {}],
  ]) {
    const { llm, bridge } = setup(say('ok'), { info: model });
    await bridge.complete({ model: 'claude/sees', messages: [user('hi')], ...body });
    const { reasoningEffort, maxTokens } = llm.calls[0];
    assert.deepEqual({ reasoningEffort, maxTokens }, expected);
  }
});

test('truncated replies never expose a tool call', async () => {
  const { bridge } = setup(async function* () {
    yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[' };
    yield { type: 'finish', reason: { kind: 'max-tokens' } };
  });
  const reply = await bridge.complete({ model: 'claude/sees', messages: [user('hi')] });
  assert.deepEqual([reply.toolCalls, reply.finishReason], [[], 'length']);
});

test('the key file is created once, and only its exact value is accepted', async () => {
  const path = join(dir, 'home', 'token');
  const token = await loadToken(path);
  assert.equal(await loadToken(path), token);
  for (const [header, ok] of [[`Bearer ${token}`, true], [undefined, false], [token, false], [`Bearer ${token}x`, false], ['Bearer ', false]]) {
    assert.equal(authorized(header, token), ok, String(header));
  }
});

test('HTTP: auth, status mapping, streaming, and cancellation on disconnect', async (t) => {
  let respond = say('hello');
  let cancelled;
  const { bridge } = setup(options => respond(options));
  const { models, chat } = createHandlers({ bridge, token: TOKEN, logger });
  const server = createServer((req, res) => (req.url === '/models' ? models : chat)(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${TOKEN}` };
  const post = (body, init) => fetch(`${origin}/chat`, { method: 'POST', headers, body: JSON.stringify({ model: 'claude/sees', messages: [user('hi')], ...body }), ...init });

  assert.equal((await fetch(`${origin}/models`)).status, 401);
  assert.equal((await fetch(`${origin}/models`, { headers })).status, 200);
  assert.equal((await post({ model: 'nope/x' })).status, 404);
  assert.equal((await (await post({})).json()).choices[0].message.content, 'hello');

  const events = await (await post({ stream: true })).text();
  assert.match(events, /"content":"hello"[\s\S]*"finish_reason":"stop"[\s\S]*data: \[DONE\]\n\n$/);

  respond = say('', { kind: 'error', failure: { code: 'AUTH', status: 401, message: 'expired' } });
  assert.equal((await post({ stream: true })).status, 502);

  const aborted = new Promise((resolve) => { cancelled = resolve; });
  const started = new Promise((resolve) => {
    respond = async function* ({ signal }) {
      signal.addEventListener('abort', cancelled);
      resolve();
      await aborted;
    };
  });
  const controller = new AbortController();
  const pending = post({}, { signal: controller.signal }).catch(() => {});
  await started;
  controller.abort();
  await Promise.all([aborted, pending]);
});
