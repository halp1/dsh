/**
 * dsh-plugin-undo, node half.
 *
 * Rewinds one Session in place. DSH logs are append-only and the store has no
 * truncation API, so a rewind unloads the live Agent, takes the store's own
 * write lease, swaps in a shortened log, and activates the Session again.
 * Browsers see that as `api-session/removed` followed by `api-session/added`.
 * @module dsh-plugin-undo
 */
import { link, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { UndoError, planRewind, truncateLog } from './log.js';

export const name = 'undo';
export const inject = ['agents', 'connection', 'sessionController', 'sessionPersistence', 'sessionQuery', 'sessions'];

export const PREVIEW_PATH = '/api/dsh-undo.preview';
export const REWIND_PATH = '/api/dsh-undo.rewind';

const EFFECT = Symbol.for('cordis.effect');

/** Work a rewind would kill. A schedule outlives the unloaded Agent, so it does not count. */
async function busyKinds(ctx, sessionId) {
  const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]));
  return activity.map(entry => entry.kind).filter(kind => kind !== 'schedule');
}

/**
 * Describe a rewind without changing anything.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {string} sessionId - Session to rewind.
 * @param {string} messageId - assistant message to rewind to.
 * @returns {Promise<{ turns: number, terminals: number, busy: string[] }>}
 */
export async function previewRewind(ctx, sessionId, messageId) {
  const stored = await ctx.sessionPersistence.stat(sessionId);
  if (stored === undefined) throw new UndoError('unknown-session', 'that conversation no longer exists', 404);
  if (stored.header.origin === 'subagent') throw new UndoError('subagent', 'subagent conversations cannot be rewound');
  using observed = await ctx.sessionQuery.observeSession(sessionId, { projectionMode: 'none' });
  const { turns } = planRewind(observed.header, observed.inheritedEventCount, observed.events, messageId);
  return {
    turns,
    terminals: ctx.get('terminalController')?.list(sessionId).length ?? 0,
    busy: await busyKinds(ctx, sessionId),
  };
}

/**
 * Find the agent-loop effect that owns one live Agent. Running it is the same
 * teardown as the owner's `AgentHandle.dispose()`, which DSH does not expose.
 */
function lifecycleDisposer(ctx, sessionId) {
  const label = `agentLoop.lifecycle(${sessionId})`;
  for (const runtime of ctx.registry.values()) {
    for (const fiber of runtime.fibers) {
      for (const dispose of fiber._disposables) {
        if (dispose[EFFECT]?.label === label) return dispose;
      }
    }
  }
  return undefined;
}

const isLive = (ctx, sessionId) => ctx.agents.get(sessionId) !== undefined || ctx.sessions.get(sessionId) !== undefined;

async function unload(ctx, sessionId) {
  if (!isLive(ctx, sessionId)) {
    // Browsers resync on this event, which an unloaded Session never emits itself.
    ctx.emit('api-session/removed', sessionId);
    return;
  }
  const dispose = lifecycleDisposer(ctx, sessionId);
  if (dispose === undefined) throw new UndoError('unsupported-host', 'this DSH version does not let the conversation be unloaded', 501);
  await dispose();
  if (isLive(ctx, sessionId)) throw new UndoError('session-live', 'the conversation is still loaded and could not be released');
}

/** A checkpoint folded from deleted events would pass for current once the log grows past it. */
async function dropCheckpoint(ctx, sessionId) {
  await ctx.get('sessionProjectionCache')?.requireTable().delete(sessionId);
}

async function writeSynced(path, bytes, mode) {
  const handle = await open(path, 'w', mode);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDir(path) {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Publish a new log atomically, and put the original back unless `verify` accepts the result.
 * @param {string} file - log to replace.
 * @param {Buffer} bytes - new content.
 * @param {() => Promise<void>} verify - reads the published log through DSH.
 */
export async function replaceLog(file, bytes, verify) {
  const dir = dirname(file);
  const staged = join(dir, `.${basename(file)}.undo-new`);
  const original = join(dir, `.${basename(file)}.undo-old`);
  try {
    await writeSynced(staged, bytes, (await stat(file)).mode);
    await rm(original, { force: true });
    await link(file, original);
    await rename(staged, file);
    try {
      await verify();
    } catch (error) {
      await rename(original, file);
      throw error;
    }
  } finally {
    await rm(staged, { force: true });
    await rm(original, { force: true });
    await syncDir(dir);
  }
}

async function cutStoredLog(ctx, sessionId, messageId) {
  // The write handle holds both the in-process claim and the cross-process lock.
  const handle = await ctx.sessionPersistence.open(sessionId, 'write');
  try {
    const { events } = await handle.read();
    const plan = planRewind(handle.header, handle.inheritedEventCount, events, messageId);
    const { location } = await ctx.sessionPersistence.stat(sessionId);
    if (location?.kind !== 'jsonl') throw new UndoError('unsupported-storage', 'only the JSONL session store is supported', 501);
    const bytes = await truncateLog(await readFile(location.path), location.path.endsWith('.zstd'), plan);
    await dropCheckpoint(ctx, sessionId);
    await replaceLog(location.path, bytes, async () => {
      using observed = await ctx.sessionQuery.observeSession(sessionId);
      if (observed.cursor !== plan.additions.at(-1).seq) throw new Error(`rewound log ends at seq ${observed.cursor}`);
    });
    return plan.turns;
  } finally {
    await handle.close();
  }
}

/**
 * Delete everything after one response and reactivate the Session.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {string} sessionId - Session to rewind.
 * @param {string} messageId - assistant message to rewind to.
 * @returns {Promise<{ turns: number }>} the number of deleted turns.
 */
export async function rewindSession(ctx, sessionId, messageId) {
  const { busy } = await previewRewind(ctx, sessionId, messageId);
  if (busy.length > 0) throw new UndoError('busy', `stop the running work first (${busy.join(', ')})`);
  try {
    await unload(ctx, sessionId);
    return { turns: await cutStoredLog(ctx, sessionId, messageId) };
  } finally {
    const { error } = await ctx.sessionController.resolveAgent(sessionId);
    if (error !== undefined) ctx.logger.warn('undo: session %s did not reactivate: %s', sessionId, error.message);
  }
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

export function apply(ctx) {
  const rewinding = new Set();

  const route = (path, run) => ctx.effect(() => ctx.connection.fetch.register({
    path,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const body = await request.json().catch(() => undefined);
      if (typeof body?.sessionId !== 'string' || typeof body.messageId !== 'string') {
        return json({ code: 'bad-request', message: 'expected { sessionId, messageId }' }, 400);
      }
      try {
        return json(await run(body.sessionId, body.messageId));
      } catch (error) {
        if (error instanceof UndoError) return json({ code: error.code, message: error.message }, error.status);
        ctx.logger.warn('undo: %s failed: %s', path, error?.stack ?? error);
        return json({ code: 'failed', message: error instanceof Error ? error.message : String(error) }, 500);
      }
    },
  }), `undo: ${path}`);

  route(PREVIEW_PATH, (sessionId, messageId) => previewRewind(ctx, sessionId, messageId));
  route(REWIND_PATH, async (sessionId, messageId) => {
    if (rewinding.has(sessionId)) throw new UndoError('rewinding', 'this conversation is already being rewound');
    rewinding.add(sessionId);
    try {
      const result = await rewindSession(ctx, sessionId, messageId);
      ctx.logger.info('undo: session %s rewound, %d turn(s) deleted', sessionId, result.turns);
      return result;
    } finally {
      rewinding.delete(sessionId);
    }
  });
}
