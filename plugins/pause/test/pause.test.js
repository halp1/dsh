import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { apply, SET_PATH, STATE_PATH } from '../src/index.js';

function harness() {
  const listeners = {};
  const routes = {};
  const cleanups = [];
  const services = {};
  const agents = new Map();
  const ctx = {
    agents,
    connection: { fetch: { register: (route) => { routes[route.path] = route.fetch; } } },
    on: (event, listener) => { listeners[event] = listener; },
    effect: (setup) => { cleanups.push(setup()); },
    inject: (_services, setup) => setup(ctx),
    provide: (name, value) => { services[name] = value; },
  };
  apply(ctx);
  const add = (id, header = {}) => agents.set(id, { id, status: 'running', session: { header } });
  add('root');
  add('child', { origin: 'subagent', parentSession: 'root' });
  add('fork', { parentSession: 'root' });

  const read = (stream) => {
    const seen = [];
    const done = (async () => {
      for await (const chunk of stream) seen.push(chunk);
    })();
    done.catch(() => {});
    return { seen, done };
  };
  return {
    listeners,
    agents,
    service: services.sessionPause,
    unload: () => cleanups.forEach(cleanup => cleanup?.()),
    stream: (options, source) => read(listeners['llm/stream'](options, () => source)),
    set: (sessionId, paused) => routes[SET_PATH](new Request(`http://dsh${SET_PATH}`, {
      method: 'POST',
      body: JSON.stringify({ sessionId, paused }),
    })),
    paused: async (sessionId) => {
      const response = await routes[STATE_PATH](new Request(`http://dsh${STATE_PATH}?sessionId=${sessionId}`));
      return (await response.json()).paused;
    },
  };
}

/** A model stream the test feeds by hand. */
function feed() {
  const { readable, writable } = new TransformStream(undefined, undefined, { highWaterMark: 100 });
  const writer = writable.getWriter();
  return { source: readable, write: chunk => writer.write(chunk), end: () => writer.close(), fail: error => writer.abort(error) };
}

test('a pause mid-response withholds chunks, keeps reading the provider, and replays in order', async () => {
  const h = harness();
  const model = feed();
  const out = h.stream({ sessionId: 'root' }, model.source);
  await model.write('a');
  await settle();
  assert.deepEqual(out.seen, ['a']);

  await h.set('root', true);
  await model.write('b');
  await model.write('c');
  await model.end();
  await settle();
  assert.deepEqual(out.seen, ['a']);

  await h.set('root', false);
  await out.done;
  assert.deepEqual(out.seen, ['a', 'b', 'c']);
});

test('a provider failure during a pause surfaces after the resume', async () => {
  const h = harness();
  const model = feed();
  const out = h.stream({ sessionId: 'root' }, model.source);
  await settle();
  await h.set('root', true);
  await model.fail(new Error('socket closed'));
  await settle();
  await h.set('root', false);
  await assert.rejects(out.done, /socket closed/);
});

test('Stop ends a held stream at once with the abort reason', async () => {
  const h = harness();
  const abort = new AbortController();
  const reason = { kind: 'user' };
  const model = feed();
  const out = h.stream({ sessionId: 'root', signal: abort.signal }, model.source);
  await settle();
  await h.set('root', true);
  await model.write('withheld');
  await settle();
  abort.abort(reason);
  await assert.rejects(out.done, error => error === reason);
  assert.deepEqual(out.seen, []);
});

test('subagents are held with their parent, while forks and title calls are not', async () => {
  const h = harness();
  await h.set('root', true);
  const chunks = async function* () { yield 'x'; };
  const child = h.stream({ sessionId: 'child' }, chunks());
  const fork = h.stream({ sessionId: 'fork' }, chunks());
  const title = h.stream({ sessionId: 'root', purpose: 'session-title' }, chunks());
  await settle();
  assert.deepEqual([child.seen, fork.seen, title.seen], [[], ['x'], ['x']]);
  assert.equal(await h.paused('child'), true);

  await h.set('child', false);
  await child.done;
  assert.equal(await h.paused('root'), false);
});

test('new tool calls wait, nested calls pass, and an aborted call falls through to the pipeline', async () => {
  const h = harness();
  const execute = h.listeners['tools/execute'];
  const agent = h.agents.get('root');
  const ran = [];
  const abort = new AbortController();
  await h.set('root', true);
  const top = execute({ agent, signal: new AbortController().signal }, () => ran.push('top'));
  const stopped = execute({ agent, signal: abort.signal }, () => ran.push('stopped'));
  await execute({ agent, parent: Symbol('run_code'), signal: abort.signal }, () => ran.push('nested'));
  assert.deepEqual(ran, ['nested']);
  abort.abort();
  await stopped;
  assert.deepEqual(ran, ['nested', 'stopped']);
  await h.set('root', false);
  await top;
  assert.deepEqual(ran, ['nested', 'stopped', 'top']);
});

test('a pause ends with its turn, cannot start on an idle session, and lifts on unload', async () => {
  const h = harness();
  const root = h.agents.get('root');
  await h.set('root', true);
  root.status = 'idle';
  h.listeners['agent/status']({ agent: root, status: 'idle' });
  assert.equal(await h.paused('root'), false);
  assert.equal((await h.set('root', true)).status, 409);
  assert.equal(h.service.pause('root'), false);

  root.status = 'running';
  assert.equal(h.service.pause('root'), true);
  assert.equal(await h.paused('child'), true);
  h.unload();
  assert.equal(await h.paused('root'), false);
});
