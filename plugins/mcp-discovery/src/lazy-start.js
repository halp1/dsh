/** Keeps MCP servers that Tool Discovery does not show by default from launching until a tool is called. */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { modeOf, resolveConfig } from './config.js';
import { installLazyTransport } from './lazy-transport.js';
import { SettingsStore, defaultSettingsFilePath } from './settings.js';

export const name = 'mcp-lazy-start';

/** Saved handshake and tool list of one server, valid only for the command that produced it. */
export function catalogStore(directory, server, config) {
  const file = join(directory, `${server}.json`);
  const { command, args, cwd, env } = config;
  const key = createHash('sha256').update(JSON.stringify([command, args, cwd, Object.entries(env ?? {}).sort()])).digest('hex');
  const load = () => {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      return saved.key === key ? saved : undefined;
    } catch { return undefined; }
  };
  const save = (body) => {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ key, ...body }), { mode: 0o600 });
    renameSync(temporary, file);
  };
  return {
    read() {
      const catalog = load()?.catalog;
      return catalog?.initialize && catalog.pages?.[''] ? catalog : undefined;
    },
    write: (catalog) => save({ catalog }),
    startDirectly: () => save({ direct: true }),
    get startsDirectly() { return load()?.direct === true; },
    clear() { rmSync(file, { force: true }); },
  };
}

/** The MCP row whose configuration produced these spawn parameters. Rows with credential templates never match. */
export function serverOf(registry, params) {
  for (const runtime of registry.values()) {
    if (runtime.name !== 'mcp-client') continue;
    for (const fiber of runtime.fibers) {
      const config = fiber.effectiveConfig;
      if (config?.transport === 'stdio' && config.command === params.command && config.cwd === params.cwd &&
          isDeepStrictEqual(config.args, params.args) &&
          Object.entries(config.env).every(([key, value]) => params.env?.[key] === value)) return config;
    }
  }
  return undefined;
}

async function loadTransport(installAnchor) {
  const client = createRequire(installAnchor).resolve('@deepseek-ai/dsh-mcp-client/package.json');
  const entry = createRequire(client).resolve('@modelcontextprotocol/client/stdio');
  // `require` resolves the CommonJS build, and the MCP client imports the ES module beside it.
  return (await import(pathToFileURL(entry.replace(/\.cjs$/u, '.mjs')).href)).StdioClientTransport;
}

/** Hold MCP rows until `ready`, because DSH starts rows in parallel and loading the SDK takes longer than spawning. */
export function holdServers(ctx, ready) {
  ctx.on('loader/patch-context', async (entry, next) => {
    if (entry.options.name === '@deepseek-ai/dsh-mcp-client') await ready;
    return next();
  }, { global: true, prepend: true });
}

export function apply(ctx, config = {}) {
  const anchor = ctx.get('profileContext')?.installAnchor;
  if (anchor === undefined) return;
  const warn = (message) => ctx.logger.warn(`mcp-lazy-start: ${message}`);
  const settingsFile = config?.settingsFile ?? defaultSettingsFilePath();
  const directory = join(dirname(settingsFile), 'catalogs');
  const none = resolveConfig({ servers: [], prefixes: [] });
  const storeFor = (params) => {
    try {
      const row = serverOf(ctx.registry, params);
      if (row === undefined) return undefined;
      const { settings } = new SettingsStore(settingsFile, none).snapshot();
      if (modeOf(settings, `mcp__${row.serverName}__.`) === 'visible') return undefined;
      const store = catalogStore(directory, row.serverName, row);
      return store.startsDirectly ? undefined : store;
    } catch (error) {
      warn(`starting a server right away: ${error.message}`);
      return undefined;
    }
  };
  const ready = loadTransport(anchor).then((Transport) => {
    ctx.effect(() => installLazyTransport(Transport, storeFor, { warn }), 'mcp-lazy-start: stdio transport');
  }).catch((error) => warn(`servers start with DSH: ${error.message}`));
  // Registered before anything is awaited, so no row can pass while the SDK loads.
  holdServers(ctx, ready);
  return ready;
}
