/**
 * dsh-plugin-opensky-bridge: an OpenAI-compatible endpoint on the DSH web
 * server, so Opensky can use any image-capable model configured in DSH.
 * @module dsh-plugin-opensky-bridge
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { Bridge, chunkFactory, completion } from './bridge.js';
import { HttpError } from './errors.js';
import { authorized, loadToken } from './token.js';

export const name = 'opensky-bridge';
export const inject = ['webServer', 'llm', 'attachments'];

export const BASE_PATH = '/opensky/v1';
const MAX_BODY_BYTES = 32 * 1024 * 1024;

export function resolveConfig(raw) {
  const { reasoningEffort = 'low', providers } = raw ?? {};
  if (typeof reasoningEffort !== 'string') throw new Error('opensky-bridge: config.reasoningEffort must be a string');
  if (providers !== undefined && (!Array.isArray(providers) || providers.some(id => typeof id !== 'string'))) {
    throw new Error('opensky-bridge: config.providers must be a list of provider ids');
  }
  return { reasoningEffort, providers };
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(payload));
}

const errorBody = error => ({ error: { message: error.message, type: error.code, code: error.code } });

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'the request body is too large');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'the request body must be JSON');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'the request body must be a JSON object');
  return body;
}

async function streamCompletion(bridge, body, signal, res) {
  const events = chunkFactory(body.model);
  const send = (event) => {
    // Headers wait for the first event, so an early failure still gets a real status code.
    if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const reply = await bridge.complete(body, signal, text => send(events.text(text)));
  events.end(reply).forEach(send);
  res.end('data: [DONE]\n\n');
}

export function createHandlers({ bridge, token, logger }) {
  const guarded = (method, run) => async (req, res) => {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    try {
      if (!authorized(req.headers.authorization, token)) throw new HttpError(401, 'missing or wrong bridge key', 'invalid_api_key');
      if (req.method !== method) throw new HttpError(405, `use ${method}`);
      await run(req, res, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      const known = error instanceof HttpError ? error : new HttpError(500, 'internal error', 'server_error');
      if (known !== error) logger.error(`opensky-bridge: ${error.stack}`);
      else if (known.status !== 401) logger.warn(`opensky-bridge: ${known.status} ${known.code}: ${known.message}`);
      if (res.headersSent) res.end(`data: ${JSON.stringify(errorBody(known))}\n\n`);
      else sendJson(res, known.status, errorBody(known));
    }
  };

  return {
    models: guarded('GET', async (_req, res) => sendJson(res, 200, { object: 'list', data: await bridge.listModels() })),
    chat: guarded('POST', async (req, res, signal) => {
      const body = await readJson(req);
      if (body.stream === true) await streamCompletion(bridge, body, signal, res);
      else sendJson(res, 200, completion(body.model, await bridge.complete(body, signal)));
    }),
  };
}

export async function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig);
  const logger = ctx.logger('opensky-bridge');
  const tokenPath = join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'opensky-bridge', 'token');
  const token = await loadToken(tokenPath);
  const bridge = new Bridge({ llm: ctx.llm, attachments: ctx.attachments, logger, config });
  const { models, chat } = createHandlers({ bridge, token, logger });
  // Opensky sends the bridge key, not a DSH login, so the handlers do their own check.
  const route = (path, handler) => ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, auth: 'anonymous', handler }), `opensky-bridge: ${path}`);
  route(`${BASE_PATH}/models`, models);
  route(`${BASE_PATH}/chat/completions`, chat);
  logger.info(`opensky-bridge: serving ${BASE_PATH}, key in ${tokenPath}`);
}
