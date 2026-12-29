/**
 * dsh-plugin-pause, node half.
 *
 * Holds one Session, and the subagents below it, at its next model or tool
 * boundary without ending the turn. Tool bodies that already started run to
 * completion. A pause lives in memory and ends when its Session goes idle.
 * @module dsh-plugin-pause
 */
import { SessionGate, holdStream } from './gate.js';

export const name = 'pause';
export const inject = ['agents'];

export const STATE_PATH = '/api/dsh-pause.state';
export const SET_PATH = '/api/dsh-pause.set';

/** Auxiliary calls such as title generation are not part of the paused turn. */
const HELD_PURPOSES = new Set([undefined, 'compaction']);

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

export function handleState(request, sessionPause) {
  const sessionId = new URL(request.url).searchParams.get('sessionId');
  if (!sessionId) return json({ error: 'sessionId is required' }, 400);
  return json({ paused: sessionPause.isPaused(sessionId) });
}

export async function handleSet(request, sessionPause) {
  const body = await request.json().catch(() => undefined);
  if (typeof body?.sessionId !== 'string' || typeof body.paused !== 'boolean') {
    return json({ error: 'expected { sessionId, paused }' }, 400);
  }
  if (!body.paused) {
    sessionPause.resume(body.sessionId);
  } else if (!sessionPause.pause(body.sessionId)) {
    return json({ error: 'the session is not running' }, 409);
  }
  return json({ paused: sessionPause.isPaused(body.sessionId) });
}

export function apply(ctx) {
  const gate = new SessionGate((sessionId) => {
    const header = ctx.agents.get(sessionId)?.session.header;
    return header?.origin === 'subagent' ? header.parentSession : undefined;
  });
  const sessionPause = {
    isPaused: sessionId => gate.isPaused(sessionId),
    /** Returns false, and holds nothing, when the Session is not running. */
    pause(sessionId) {
      if (ctx.agents.get(sessionId)?.status !== 'running') return false;
      gate.pause(sessionId);
      return true;
    },
    resume: sessionId => gate.resume(sessionId),
  };
  ctx.provide('sessionPause', sessionPause);

  ctx.effect(() => () => gate.releaseAll(), 'pause: release on unload');

  ctx.on('llm/stream', (options, next) => {
    const { sessionId, purpose, signal } = options;
    if (sessionId === undefined || !HELD_PURPOSES.has(purpose)) return next();
    return (async function* () {
      await gate.wait(sessionId, signal);
      yield* holdStream(next(), gate, sessionId, signal);
    })();
  });

  // Prepended to sit outside the tool timeout policy, so held time is not charged to the tool.
  ctx.on('tools/execute', async (exec, next) => {
    // A nested call belongs to a tool body that is already running on its own clock.
    if (exec.agent !== undefined && exec.parent === undefined) {
      // After an abort the pipeline itself reports the call as cancelled.
      await gate.wait(exec.agent.id, exec.signal).catch(() => {});
    }
    return next();
  }, { prepend: true });

  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') gate.release(agent.id);
  });
  ctx.on('agent/disposed', ({ agent }) => gate.release(agent.id));

  ctx.inject(['connection'], (ctx) => {
    const route = (path, method, handler) => ctx.effect(() => ctx.connection.fetch.register({
      path,
      methods: [method],
      requestBody: 'buffered',
      fetch: async request => handler(request, sessionPause),
    }), `pause: ${path}`);
    route(STATE_PATH, 'GET', handleState);
    route(SET_PATH, 'POST', handleSet);
  });
}
