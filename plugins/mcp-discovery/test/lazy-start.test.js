import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installLazyTransport } from '../src/lazy-transport.js';
import { catalogStore, holdServers, serverOf } from '../src/lazy-start.js';

// The real SDK client and transport, because the patch depends on their connection sequence.
const host = createRequire(process.env.DSH_TEST_RUNTIME ?? resolve(dirname(process.execPath), '../lib/node_modules/@deepseek-ai/dsh/package.json'));
const sdk = createRequire(host.resolve('@deepseek-ai/dsh-mcp-client/package.json'));
const load = (name) => import(pathToFileURL(sdk.resolve(name).replace(/\.cjs$/u, '.mjs')).href);
const { Client } = await load('@modelcontextprotocol/client');
const { StdioClientTransport } = await load('@modelcontextprotocol/client/stdio');
const SERVER = fileURLToPath(new URL('./lazy-server.mjs', import.meta.url));

async function until(check) {
  for (let i = 0; i < 200; i++) { if (check()) return; await sleep(25); }
  assert.fail('condition was not met');
}

function setup(t, env = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-lazy-start-'));
  const log = join(directory, 'log');
  writeFileSync(log, '');
  const config = { command: process.execPath, args: [SERVER], cwd: directory, env: { LOG: log, ...env } };
  const store = catalogStore(join(directory, 'catalogs'), 'fake', config);
  t.after(installLazyTransport(StdioClientTransport, () => store, { parkAfterMs: 50 }));
  t.after(() => rmSync(directory, { recursive: true }));
  const lines = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const running = () => lines().filter((line) => line.startsWith('start')).map((line) => Number(line.slice(6)))
    .filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
  const connect = async () => {
    const changes = [];
    const client = new Client({ name: 'test', version: '1' }, { capabilities: {}, versionNegotiation: { mode: 'auto' },
      listChanged: { tools: { autoRefresh: false, debounceMs: 0, onChanged: () => changes.push(1) } } });
    await client.connect(new StdioClientTransport(config));
    t.after(() => client.close());
    const { tools } = await client.listTools(undefined, { cacheMode: 'refresh' });
    return { client, changes, names: tools.map((tool) => tool.name) };
  };
  const reset = () => writeFileSync(log, '');
  return { directory, log, config, store, lines, running, connect, reset };
}

test('a server runs once to save its tools, then only when a tool is called', async (t) => {
  const f = setup(t);
  const first = await f.connect();
  assert.deepEqual(first.names, ['echo', 'second']);
  assert.equal(f.lines().filter((line) => line.startsWith('start')).length, 1);
  await until(() => f.running().length === 0);
  assert.equal(statSync(join(f.directory, 'catalogs', 'fake.json')).mode & 0o777, 0o600);
  await first.client.close();

  f.reset();
  const { client, names } = await f.connect();
  assert.deepEqual(names, ['echo', 'second']);
  assert.equal(client.getInstructions(), 'Use echo.');
  assert.deepEqual(f.lines(), [], 'connecting and listing launched nothing');

  const results = await Promise.all(['echo', 'second'].map((name) => client.callTool({ name, arguments: {} })));
  assert.deepEqual(results.map((result) => result.content[0].text), ['echo', 'second']);
  assert.equal(f.lines().filter((line) => line.startsWith('start')).length, 1, 'concurrent calls share one launch');
  await sleep(150);
  assert.equal(f.running().length, 1, 'a used server stays running');
  await client.close();
  await until(() => f.running().length === 0);
});

test('a started server with different tools updates the client and the saved list', async (t) => {
  const f = setup(t);
  await (await f.connect()).client.close();
  writeFileSync(`${f.log}.extra`, '');
  const { client, changes, names } = await f.connect();
  assert.deepEqual(names, ['echo', 'second']);
  await client.callTool({ name: 'echo', arguments: {} });
  await until(() => changes.length === 1);
  assert.deepEqual((await client.listTools(undefined, { cacheMode: 'refresh' })).tools.map((tool) => tool.name), ['echo', 'second', 'added']);
  assert.equal(f.store.read().pages.two.tools.length, 2);
});

test('a server that no longer starts fails the call, closes the connection and drops its saved list', async (t) => {
  const f = setup(t);
  await (await f.connect()).client.close();
  const { client } = await f.connect();
  let closed = false;
  client.onclose = () => { closed = true; };
  writeFileSync(`${f.log}.broken`, '');
  await assert.rejects(client.callTool({ name: 'echo', arguments: {} }));
  await until(() => closed);
  assert.equal(existsSync(join(f.directory, 'catalogs', 'fake.json')), false);
});

test('a server that refuses the older handshake is marked to launch normally', async (t) => {
  const f = setup(t, { MODERN: '1' });
  await assert.rejects(f.connect());
  assert.equal(f.store.read(), undefined);
  assert.equal(f.store.startsDirectly, true);
  assert.equal(catalogStore(join(f.directory, 'catalogs'), 'fake', { ...f.config, args: ['other'] }).startsDirectly, false);
});

test('saved lists belong to one command, and rows are matched by what they spawn', (t) => {
  const f = setup(t);
  f.store.write({ initialize: {}, pages: { '': { tools: [] } } });
  assert.ok(f.store.read());
  assert.equal(catalogStore(join(f.directory, 'catalogs'), 'fake', { ...f.config, args: ['other'] }).read(), undefined);
  const row = { ...f.config, transport: 'stdio', serverName: 'fake' };
  const registry = new Map([['a', { name: 'other', fibers: [{ effectiveConfig: row }] }], ['b', { name: 'mcp-client', fibers: [{ effectiveConfig: { transport: 'streamable-http' } }, { effectiveConfig: row }] }]]);
  assert.equal(serverOf(registry, { ...f.config, env: { PATH: '/bin', ...f.config.env } }), row);
  assert.equal(serverOf(registry, { ...f.config, env: { LOG: 'elsewhere' } }), undefined);
});

test('MCP rows wait for the hook and other rows do not', async () => {
  const { Context } = await import(pathToFileURL(host.resolve('@deepseek-ai/cordis')).href);
  const ctx = new Context();
  const gate = Promise.withResolvers();
  const started = [];
  const plugin = ctx.plugin({ name: 'hold', apply: (child) => holdServers(child, gate.promise) });
  await plugin.await();
  const start = (name) => ctx.waterfall('loader/patch-context', { options: { name } }, async () => { started.push(name); });
  const server = start('@deepseek-ai/dsh-mcp-client');
  await start('other');
  await sleep(20);
  assert.deepEqual(started, ['other']);
  gate.resolve();
  await server;
  assert.deepEqual(started, ['other', '@deepseek-ai/dsh-mcp-client']);
  await ctx.fiber.dispose();
});
