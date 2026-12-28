/**
 * dsh-plugin-workspace-relink, node half.
 *
 * Points an existing Workspace at another folder, typically the same project
 * after a rename on disk, without losing its Sessions. Every Session log whose
 * header cwd is the old folder is rewritten (header `cwd` and
 * `working-directory/change` events) and moved under the new folder's project
 * directory, then the Workspace record takes the new path. When the new
 * folder already has its own Workspace, the Sessions join it and the old
 * registration is removed.
 *
 * The registry exposes no path mutation, so this plugin drives a few of its
 * private members inside the registry's own write queue. `assertSupported`
 * names them, so a DSH upgrade that renames one fails loudly instead of
 * half-applying.
 * @module dsh-plugin-workspace-relink
 */

import { mkdir, open, readFile, realpath, rename, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { pathMapper, projectKey, relinkLog } from './log.js';

export const name = 'workspace-relink';
export const inject = ['webServer', 'connection', 'workspaceRegistry', 'sessionPersistence', 'agents', 'sessions'];

export const PREVIEW_PATH = '/workspace-relink/preview';
export const RELINK_PATH = '/workspace-relink/relink';

const MAX_BODY_BYTES = 16 * 1024;
const REGISTRY_INTERNALS = ['enqueueOperation', 'requireTable', 'replaceHeaderIndex', 'listStoredHeaders', 'indexLiveSessions', 'rebuildEntities', 'deleteKnown'];
const EFFECT = Symbol.for('cordis.effect');

/** A refusal the browser shows as-is. */
export class RelinkError extends Error {
  /**
   * @param {string} code - stable machine-readable reason.
   * @param {string} message - human-readable explanation.
   * @param {number} status - HTTP status.
   */
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function assertSupported(ctx) {
  const missing = REGISTRY_INTERNALS.filter(key => typeof ctx.workspaceRegistry[key] !== 'function');
  if (ctx.workspaceRegistry.environments !== undefined && typeof ctx.workspaceRegistry.requireEnvironmentTable !== 'function') missing.push('requireEnvironmentTable');
  const tracker = ctx.sessionPersistence.tracker;
  if (typeof tracker?.claimWrite !== 'function' || typeof tracker?.releaseClaim !== 'function') missing.push('sessionPersistence.tracker');
  if (missing.length > 0) {
    throw new RelinkError('unsupported-host', `this DSH version lacks ${missing.join(', ')}`, 501);
  }
}

/** The folder new Sessions start in. DSH 0.4 workspaces own an environment instead of naming one directory. */
function directoryOf(registry, workspace) {
  return workspace.path ?? registry.environments.mainDirectory(workspace.defaultEnvironmentId);
}

/** Point the Workspace at `target`, keeping any further folders it lists. Runs inside the registry's write queue. */
async function setDirectory(registry, workspace, target, updatedAt) {
  if (workspace.defaultEnvironmentId === undefined) {
    await registry.requireTable().update(workspace.id, record => ({ ...record, path: target, updatedAt }));
    return;
  }
  await registry.requireEnvironmentTable().update(workspace.defaultEnvironmentId, record => ({
    ...record,
    resources: [{ kind: 'dir', path: target }, ...record.resources.slice(1).filter(({ path }) => path !== target)],
    updatedAt,
  }));
}

/** Trim trailing separators without collapsing a filesystem root. */
function trimDir(path) {
  return path.replace(/(?<=.)[/\\]+$/, '');
}

/**
 * Resolve and validate the target folder.
 * @returns {Promise<string>} the canonical directory.
 */
async function resolveTarget(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new RelinkError('bad-path', 'choose an absolute folder path', 400);
  let canonical;
  try {
    canonical = await realpath(path);
  } catch {
    throw new RelinkError('missing-folder', `folder does not exist: ${path}`, 400);
  }
  if (!(await stat(canonical)).isDirectory()) throw new RelinkError('not-a-folder', `not a folder: ${canonical}`, 400);
  return canonical;
}

/**
 * Plan one relink without changing anything.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {string} workspaceId - Workspace to move.
 * @param {string} path - requested folder.
 */
export async function planRelink(ctx, workspaceId, path) {
  const registry = ctx.workspaceRegistry;
  assertSupported(ctx);
  const workspace = registry.get(workspaceId);
  if (workspace === undefined) throw new RelinkError('unknown-workspace', 'that workspace no longer exists', 404);
  const target = await resolveTarget(path);
  const from = trimDir(directoryOf(registry, workspace));
  if (target === from) throw new RelinkError('same-folder', 'the workspace already uses that folder', 400);
  const owner = registry.list().find(entry => entry.id !== workspaceId && directoryOf(registry, entry) === target);

  const accounted = new Set(registry.requireTable().get(workspaceId)?.sessionIds ?? []);
  const snapshots = await ctx.sessionPersistence.list();
  const sessions = snapshots.filter(({ header }) => typeof header.cwd === 'string'
    && (trimDir(header.cwd) === from || accounted.has(header.id)));
  return { workspace, target, owner, sessions };
}

/** Collect running work across the planned Sessions through the archive admission waterfall. */
async function activityOf(ctx, sessions) {
  const busy = [];
  for (const { header } of sessions) {
    const activity = await ctx.waterfall('workspace/session-activity', { sessionId: header.id }, () => Promise.resolve([]));
    if (activity.length > 0) busy.push({ sessionId: header.id, kinds: activity.map(entry => entry.kind) });
  }
  return busy;
}

/**
 * Find the agent-loop lifecycle effect that owns one live Agent. It runs the
 * same teardown as the owner's `AgentHandle.dispose()`: stop the idle loop,
 * drain and close the write handle, and leave the registries. The session
 * controller resumes the Agent from storage on its next request.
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

async function releaseLive(ctx, sessionIds) {
  for (const sessionId of sessionIds) {
    if (ctx.agents.get(sessionId) === undefined && ctx.sessions.get(sessionId) === undefined) continue;
    const dispose = lifecycleDisposer(ctx, sessionId);
    if (dispose !== undefined) await dispose();
    if (ctx.agents.get(sessionId) !== undefined || ctx.sessions.get(sessionId) !== undefined) {
      throw new RelinkError('session-live', `session ${sessionId} is still loaded and could not be released`);
    }
  }
}

async function writeSynced(path, bytes) {
  const handle = await open(path, 'wx');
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

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Lay out where each Session log moves. The sessions root and the encoded
 * session directory come from the backend's own reported location.
 */
export function layoutMoves(sessions, from, to) {
  return sessions.map(({ header, location }) => {
    if (location?.kind !== 'jsonl') throw new RelinkError('unsupported-storage', `session ${header.id} is not stored as a JSONL log`, 501);
    const sessionDir = dirname(location.path);
    const projectDir = dirname(sessionDir);
    if (basename(projectDir) !== projectKey(header.cwd)) {
      throw new RelinkError('unexpected-layout', `session ${header.id} is not under its project directory (${location.path})`, 500);
    }
    // A member's cwd may be another spelling of the folder, such as a symlink, so it maps to the root too.
    const mapWorkspace = pathMapper(from, to);
    const mapOwn = pathMapper(trimDir(header.cwd), to);
    const map = path => mapWorkspace(path) ?? mapOwn(path);
    const targetDir = join(dirname(projectDir), projectKey(map(header.cwd)), basename(sessionDir));
    return {
      id: header.id,
      file: location.path,
      sessionDir,
      projectDir,
      targetDir,
      map,
      compression: location.path.endsWith('.zstd') ? 'zstd' : 'none',
    };
  });
}

/** Rewrite one log beside the original, move its session directory, then publish the rewrite. */
export async function moveSession(move) {
  const bytes = await readFile(move.file);
  const { bytes: next } = await relinkLog(bytes, move.compression, move.map);
  const name = basename(move.file);
  const staged = join(move.sessionDir, `.${name}.relink-${process.pid}`);
  await writeSynced(staged, next);
  const same = move.targetDir === move.sessionDir;
  if (!same) {
    await mkdir(dirname(move.targetDir), { recursive: true });
    await rename(move.sessionDir, move.targetDir);
  }
  await rename(join(move.targetDir, basename(staged)), join(move.targetDir, name));
  await syncDir(move.targetDir);
  if (!same) {
    await syncDir(dirname(move.targetDir));
    await rmdir(move.projectDir).catch(() => {});
  }
}

/**
 * Move a Workspace and its Sessions to another folder.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {string} workspaceId - Workspace to move.
 * @param {string} path - new folder.
 * @returns {Promise<{ workspaceId: string, path: string, sessions: number, merged: boolean }>}
 */
export async function relinkWorkspace(ctx, workspaceId, path) {
  const registry = ctx.workspaceRegistry;
  assertSupported(ctx);
  return registry.enqueueOperation(async () => {
    const plan = await planRelink(ctx, workspaceId, path);
    const { workspace, target, owner } = plan;
    const busy = await activityOf(ctx, plan.sessions);
    if (busy.length > 0) {
      throw new RelinkError('sessions-busy', `${busy.length} session(s) are still running work; stop them first`);
    }
    const ids = plan.sessions.map(({ header }) => header.id);
    // Each write claim keeps a watching client from resuming an Agent mid-move.
    // It is taken right after release so no resume can slip in between.
    const tracker = ctx.sessionPersistence.tracker;
    const claimed = [];
    let moves;
    try {
      for (const id of ids) {
        await releaseLive(ctx, [id]);
        try {
          tracker.claimWrite(id);
        } catch (error) {
          throw new RelinkError('session-live', `session ${id} is in use: ${error instanceof Error ? error.message : String(error)}`);
        }
        claimed.push(id);
      }
      const listed = new Set(ids);
      const sessions = (await ctx.sessionPersistence.list()).filter(({ header }) => listed.has(header.id) && header.cwd !== undefined);
      moves = layoutMoves(sessions, trimDir(directoryOf(registry, workspace)), target);
      for (const move of moves) {
        if (move.targetDir !== move.sessionDir && await exists(move.targetDir)) {
          throw new RelinkError('target-exists', `a log for session ${move.id} already exists at ${move.targetDir}`);
        }
      }
      for (const move of moves) await moveSession(move);
    } finally {
      for (const id of claimed) tracker.releaseClaim(id);
    }

    const table = registry.requireTable();
    const now = () => new Date().toISOString();
    if (owner === undefined) {
      await setDirectory(registry, workspace, target, now());
    } else {
      // Startup refuses a Session accounted by two Workspaces, so it leaves the old record first.
      const joining = table.get(workspace.id)?.sessionIds ?? [];
      await table.update(workspace.id, record => ({ ...record, sessionIds: [], updatedAt: now() }));
      await table.update(owner.id, record => ({
        ...record,
        sessionIds: [...record.sessionIds, ...joining.filter(id => !record.sessionIds.includes(id))],
        updatedAt: now(),
      }));
    }
    await registry.replaceHeaderIndex(await registry.listStoredHeaders());
    await registry.indexLiveSessions();
    registry.rebuildEntities();
    if (owner !== undefined) await registry.deleteKnown(workspace.id);

    return { workspaceId: owner?.id ?? workspace.id, path: target, sessions: moves.length, merged: owner !== undefined };
  });
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new RelinkError('too-large', 'request body is too large', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } catch {
    throw new RelinkError('bad-request', 'body must be JSON', 400);
  }
}

function sendError(ctx, res, error) {
  if (error instanceof RelinkError) {
    sendJson(res, error.status, { code: error.code, message: error.message });
    return;
  }
  ctx.logger.warn('workspace-relink failed: %s', error?.stack ?? error);
  sendJson(res, 500, { code: 'failed', message: error instanceof Error ? error.message : String(error) });
}

/**
 * Host plugin body: two routes behind the Connection fence.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 */
export function apply(ctx) {
  // DSH 0.3 and later admit the request before the handler and pass its Peer.
  const rejected = (req, res, peer) => {
    const admission = peer === undefined ? ctx.connection.admit(req) : { peer };
    if (admission.peer?.principal.kind === 'owner') return false;
    res.statusCode = admission.rejection ?? 403;
    res.end();
    return true;
  };

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: PREVIEW_PATH,
    handler: async (req, res, peer) => {
      if (rejected(req, res, peer)) return;
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.setHeader('allow', 'POST');
        res.end();
        return;
      }
      try {
        const { workspaceId, path } = await readJson(req);
        const plan = await planRelink(ctx, workspaceId, path);
        const busy = await activityOf(ctx, plan.sessions);
        sendJson(res, 200, {
          path: plan.target,
          sessions: plan.sessions.filter(({ header }) => header.origin !== 'subagent').length,
          busy: busy.length,
          merge: plan.owner === undefined ? null : { workspaceId: plan.owner.id, title: plan.owner.title },
          oldFolderExists: (await exists(directoryOf(ctx.workspaceRegistry, plan.workspace))),
        });
      } catch (error) {
        sendError(ctx, res, error);
      }
    },
  }), `workspace-relink: POST ${PREVIEW_PATH}`);

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: RELINK_PATH,
    handler: async (req, res, peer) => {
      if (rejected(req, res, peer)) return;
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.setHeader('allow', 'POST');
        res.end();
        return;
      }
      try {
        const { workspaceId, path } = await readJson(req);
        const result = await relinkWorkspace(ctx, workspaceId, path);
        ctx.logger.info('workspace %s now uses %s (%d sessions relinked)', result.workspaceId, result.path, result.sessions);
        sendJson(res, 200, result);
      } catch (error) {
        sendError(ctx, res, error);
      }
    },
  }), `workspace-relink: POST ${RELINK_PATH}`);
}
