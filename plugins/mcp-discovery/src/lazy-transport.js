/**
 * Defers the process behind an MCP stdio transport until a request needs it.
 *
 * The client still sees an open connection. Its handshake and tool list are answered from the
 * catalog saved the last time the server ran, and any other request starts the process.
 */
const LIST = 'tools/list';
const PARK_AFTER_MS = 2000;
const WAKE_TIMEOUT_MS = 60_000;
const own = 'dsh-lazy-';
const pageKey = (params) => params?.cursor ?? '';
const isRequest = (message) => message.method !== undefined && message.id !== undefined;

/** Advertise list changes, so the client listens when a started server differs from its saved catalog. */
function withListChanged(result) {
  if (!result.capabilities?.tools) return result;
  return { ...result, capabilities: { ...result.capabilities, tools: { ...result.capabilities.tools, listChanged: true } } };
}

const complete = (pages) => {
  const seen = new Set();
  let cursor = '';
  while (!seen.has(cursor)) {
    seen.add(cursor);
    const page = pages[cursor];
    if (page === undefined) return false;
    if (page.nextCursor === undefined) return true;
    cursor = page.nextCursor;
  }
  return false;
};

class LazyConnection {
  /**
   * @param outer - transport the MCP client holds.
   * @param spawn - creates an unstarted transport that launches the real process.
   * @param store - `{ read(), write(catalog), clear(), startDirectly() }` for this server's saved catalog.
   */
  constructor(outer, spawn, store, { parkAfterMs = PARK_AFTER_MS, wakeTimeoutMs = WAKE_TIMEOUT_MS, warn = () => {} } = {}) {
    Object.assign(this, { outer, spawn, store, parkAfterMs, wakeTimeoutMs, warn });
    this.catalog = store.read();
    this.pages = {};
    this.pending = new Map();
    this.ownPending = new Map();
    this.nextId = 0;
  }

  /** The process launches with the first message that needs it. */
  async start() {}

  async launch() {
    const inner = this.spawn();
    this.inner = inner;
    inner.onmessage = (message) => this.receive(message);
    inner.onerror = (error) => this.outer.onerror?.(error);
    inner.onclose = () => {
      if (this.inner !== inner) return;
      this.inner = undefined;
      this.closed();
    };
    await inner.start();
  }

  receive(message) {
    if (message.method === undefined && typeof message.id === 'string' && message.id.startsWith(own)) {
      const waiter = this.ownPending.get(message.id);
      this.ownPending.delete(message.id);
      if (message.error) waiter?.reject(new Error(message.error.message));
      else waiter?.resolve(message.result);
      return;
    }
    const request = message.method === undefined ? this.pending.get(message.id) : undefined;
    if (request !== undefined) {
      this.pending.delete(message.id);
      if (message.result !== undefined) message = this.record(request, message);
      // A server that only speaks the newer protocol cannot be deferred, so the reconnect launches it normally.
      else if (request.method === 'initialize') this.store.startDirectly();
    }
    this.outer.onmessage?.(message);
    if (request?.method === LIST) this.saved();
  }

  record(request, message) {
    if (request.method === 'initialize') {
      this.initialize = message.result;
      return { ...message, result: withListChanged(message.result) };
    }
    if (request.method === LIST) {
      if (pageKey(request.params) === '') this.pages = {};
      this.pages[pageKey(request.params)] = message.result;
    }
    return message;
  }

  saved() {
    if (this.initialize === undefined || !complete(this.pages)) return;
    this.save({ initialize: this.initialize, pages: { ...this.pages } });
    if (this.used) return;
    clearTimeout(this.parkTimer);
    this.parkTimer = setTimeout(() => this.park(), this.parkAfterMs);
    this.parkTimer.unref?.();
  }

  save(catalog) {
    this.catalog = catalog;
    try { this.store.write(catalog); }
    catch (error) { this.warn(`could not save the tool list: ${error.message}`); }
  }

  park() {
    if (this.used || this.pending.size > 0 || this.inner === undefined) return;
    const inner = this.inner;
    this.inner = undefined;
    this.parking = inner.close().catch((error) => this.warn(`could not stop the server: ${error.message}`));
  }

  cached(message) {
    if (message.method === 'initialize') return { result: withListChanged(this.catalog.initialize) };
    if (message.method === 'ping') return { result: {} };
    const page = message.method === LIST ? this.catalog.pages[pageKey(message.params)] : undefined;
    return page === undefined ? undefined : { result: page };
  }

  reply(message, body) {
    queueMicrotask(() => { if (!this.isClosed) this.outer.onmessage?.({ jsonrpc: '2.0', id: message.id, ...body }); });
  }

  async send(message) {
    if (this.isClosed) throw new Error('Not connected');
    // The newer protocol holds a live subscription, so offer the client only the older handshake.
    if (message.method === 'server/discover') return this.reply(message, { error: { code: -32601, message: 'Method not found' } });
    if (message.method === 'initialize') {
      this.clientParams = message.params;
      // Without a saved catalog the server runs once, and stops after the client has listed its tools.
      if (this.catalog === undefined) await this.launch();
    }
    if (this.inner === undefined && this.waking === undefined) {
      if (!isRequest(message)) return;
      const reply = this.cached(message);
      if (reply !== undefined) return this.reply(message, reply);
      this.waking = this.wake().finally(() => { this.waking = undefined; });
    }
    // The server may ask the client something during its handshake, so replies cannot wait for it to finish.
    if (this.waking !== undefined && message.method !== undefined) await this.waking;
    if (this.inner === undefined) throw new Error('Not connected');
    if (isRequest(message)) {
      this.pending.set(message.id, message);
      if (!['initialize', 'ping', LIST].includes(message.method)) {
        this.used = true;
        clearTimeout(this.parkTimer);
      }
    }
    await this.inner.send(message);
  }

  request(method, params) {
    const id = `${own}${++this.nextId}`;
    const { promise, resolve, reject } = Promise.withResolvers();
    this.ownPending.set(id, { resolve, reject });
    this.inner.send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }).catch(reject);
    return promise;
  }

  async wake() {
    this.used = true;
    await this.parking;
    if (this.isClosed) throw new Error('Not connected');
    const timer = setTimeout(() => void this.close(), this.wakeTimeoutMs);
    try {
      await this.launch();
      this.initialize = await this.request('initialize', this.clientParams);
      await this.inner.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    } catch (error) {
      // The saved list may describe a server that no longer starts this way, so the reconnect runs it for real.
      this.store.clear();
      await this.close();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    this.refresh().catch((error) => { if (!this.isClosed) this.warn(`could not refresh the tool list: ${error.message}`); });
  }

  async refresh() {
    const pages = {};
    for (let cursor = ''; cursor !== undefined && pages[cursor] === undefined;) {
      pages[cursor] = await this.request(LIST, cursor === '' ? undefined : { cursor });
      cursor = pages[cursor].nextCursor;
    }
    const before = JSON.stringify(this.catalog);
    const next = { initialize: this.initialize, pages };
    if (JSON.stringify(next) === before) return;
    const toolsChanged = JSON.stringify(this.catalog.pages) !== JSON.stringify(pages);
    this.save(next);
    if (toolsChanged) this.outer.onmessage?.({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
  }

  closed() {
    if (this.isClosed) return;
    this.isClosed = true;
    clearTimeout(this.parkTimer);
    for (const { reject } of this.ownPending.values()) reject(new Error('The MCP server exited while starting'));
    this.ownPending.clear();
    this.outer.onclose?.();
  }

  async close(method = 'close') {
    const inner = this.inner;
    this.inner = undefined;
    this.closed();
    await Promise.all([inner?.[method](), this.parking]);
  }
}

/**
 * Patch a stdio transport class. Patching the prototype keeps the class identity the MCP SDK checks
 * before it probes a server in a separate process.
 * @param Transport - the SDK's `StdioClientTransport`.
 * @param storeFor - maps spawn parameters to a catalog store, or undefined to launch right away.
 * @returns a function that restores the class. Open connections keep working.
 */
export function installLazyTransport(Transport, storeFor, options) {
  const proto = Transport.prototype;
  const original = { start: proto.start, send: proto.send, close: proto.close, _dispose: proto._dispose };
  const connections = new WeakMap();
  const direct = new WeakSet();
  const patched = {
    start() {
      if (direct.has(this)) return original.start.call(this);
      const store = connections.has(this) ? undefined : storeFor(this._serverParams);
      if (store === undefined) return original.start.call(this);
      const connection = new LazyConnection(this, () => {
        const inner = new Transport(this._serverParams);
        direct.add(inner);
        return inner;
      }, store, options);
      connections.set(this, connection);
      return connection.start();
    },
    send(message, ...rest) {
      return connections.get(this)?.send(message) ?? original.send.call(this, message, ...rest);
    },
    close() {
      return connections.get(this)?.close() ?? original.close.call(this);
    },
    _dispose() {
      return connections.get(this)?.close('_dispose') ?? original._dispose.call(this);
    },
  };
  Object.assign(proto, patched);
  return () => {
    // Existing lazy connections still dispatch through the patched methods, so only stop creating new ones.
    if (proto.start === patched.start) proto.start = original.start;
  };
}
