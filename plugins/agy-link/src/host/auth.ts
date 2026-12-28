// AuthHelper: in-GUI sign-in through the official `agy login --no-browser`.
// agy prints the consent URL and waits on stdin for the authorization code;
// the panel shows the URL and pipes the code back. The plugin never reads,
// writes or copies the credential, which agy owns end to end.
import { extractAuthUrl, looksLikeAuthFailure } from '../common/types.ts'
import { consoleOutputEncoding, makeLineDecoder } from '../runtime/agy/console.ts'
import { probeProcess, proxyEnvFor, startAgyProcess, type RunningProcess } from './runner.ts'
import { detectSystemProxy } from '../runtime/net/system-proxy.ts'

export type AuthPhase = 'idle' | 'pending' | 'submitting' | 'ok' | 'failed' | 'signed-out'

export interface AuthStatus {
  phase: AuthPhase;
  accountId?: string;
  url?: string;
  qrDataUrl?: string;
  startedAt?: number;
  /** agy hard-codes a wait for the code; fresh URL after that. */
  expiresAt?: number;
  message?: string;
}

const URL_WAIT_MS = 20_000;
const CODE_SETTLE_MS = 90_000;

export class AuthHelper {
  private state: AuthStatus = { phase: 'idle' };
  private probe: RunningProcess | null = null;
  private capturedUrl: string | null = null;
  private urlWaiter: ((url: string | null) => void) | null = null;
  private urlTimer: NodeJS.Timeout | null = null;
  private activeAccountId: string | null = null;
  /** Monotonic begin() generation; a superseded begin must not write state. */
  private beginSeq = 0;

  private signedInCache: { value: boolean | null; at: number } | null = null
  private signedInFlight: Promise<boolean | null> | null = null

  constructor(private readonly bin: () => string | null) {}

  status(): AuthStatus {
    return { ...this.state };
  }

  /**
   * `agy login --status` exits 0 when signed in and 1 otherwise. Cached for
   * 60s and shared across concurrent callers. Returns null when the binary is
   * missing or the probe fails. An active login flow skips the probe.
   */
  async probeSignedIn(force = false): Promise<boolean | null> {
    if (this.state.phase === 'pending' || this.state.phase === 'submitting') return null
    if (this.state.phase === 'ok') return true
    if (!force && this.signedInCache !== null && Date.now() - this.signedInCache.at < 60_000) {
      return this.signedInCache.value
    }
    if (this.signedInFlight !== null) return this.signedInFlight
    const bin = this.bin()
    if (!bin) return null
    this.signedInFlight = (async () => {
      let value: boolean | null = null
      try {
        const out = await probeProcess(bin, ['login', '--status'], 15_000)
        if (out.code === 0) value = true
        else if (out.code === 1) value = false
      } catch {
        value = null
      }
      this.signedInCache = { value, at: Date.now() }
      this.signedInFlight = null
      return value
    })()
    return this.signedInFlight
  }

  /** status() enriched with a lazily probed login state for idle phases. */
  async resolvedStatus(): Promise<AuthStatus> {
    const st = this.status()
    if (st.phase !== 'idle') return st
    const signedIn = await this.probeSignedIn()
    if (signedIn === true) return { phase: 'ok', message: 'signed in' }
    if (signedIn === false) return { phase: 'signed-out', message: 'agy is not signed in — run /agy auth' }
    return st
  }

  private startProbe(proxyUrl?: string): RunningProcess | null {
    const bin = this.bin();
    if (!bin) return null;
    this.cancel();
    this.capturedUrl = null;
    const env = { ...process.env, ...proxyEnvFor(proxyUrl || detectSystemProxy()) }
    const proc = startAgyProcess({
      bin,
      args: ['login', '--no-browser'],
      timeoutMs: 5 * 60_000,
      keepStdin: true,
      // A browser login is legitimately silent on stdout for minutes; let
      // agy's stderr chatter keep the idle watchdog fed.
      stderrKeepalive: true,
      env,
      onLine: (line) => {
        if (this.capturedUrl) return;
        const url = extractAuthUrl(line);
        if (url) {
          this.capturedUrl = url;
          this.urlWaiter?.(url);
          this.urlWaiter = null;
          if (this.urlTimer) clearTimeout(this.urlTimer);
          this.urlTimer = null;
        }
      },
    });
    // Decode complete lines so pipe chunk boundaries cannot truncate the URL.
    const stderrDecoder = makeLineDecoder(consoleOutputEncoding());
    const captureStderrUrl = (text: string) => {
      if (this.probe !== proc || this.capturedUrl) return;
      const url = extractAuthUrl(text);
      if (url) {
        this.capturedUrl = url;
        this.urlWaiter?.(url);
        this.urlWaiter = null;
        if (this.urlTimer) clearTimeout(this.urlTimer);
        this.urlTimer = null;
      }
    };
    proc.child.stderr?.on('data', (chunk: Buffer) => {
      if (this.capturedUrl) return;
      captureStderrUrl(stderrDecoder.push(chunk));
    });
    proc.child.stderr?.once('end', () => captureStderrUrl(stderrDecoder.flush()));
    this.probe = proc;
    return proc;
  }

  /** Start (or restart) the login flow; resolves with the consent URL. */
  async begin(accountId?: string, proxyUrl?: string): Promise<AuthStatus> {
    const seq = ++this.beginSeq;
    this.activeAccountId = accountId || null;
    const proc = this.startProbe(proxyUrl);
    if (!proc) {
      this.state = { phase: 'failed', accountId: this.activeAccountId || undefined, message: 'agy binary not found' };
      return this.status();
    }
    const startedAt = Date.now();
    this.state = { phase: 'pending', accountId: this.activeAccountId || undefined, startedAt, expiresAt: startedAt + 120_000 };
    const url = await new Promise<string | null>((resolve) => {
      this.urlWaiter = resolve;
      this.urlTimer = setTimeout(() => {
        this.urlWaiter = null;
        resolve(null);
      }, URL_WAIT_MS);
    });
    // A cancel() or a newer begin() resolved our waiter: a stale begin must
    // not clobber the newer flow's state (it used to overwrite `pending` with
    // "already authenticated?" right after a restart).
    if (seq !== this.beginSeq) return this.status();
    if (this.urlTimer) clearTimeout(this.urlTimer);
    this.urlTimer = null;
    if (!url) {
      // No URL within the window: agy is probably already signed in.
      this.state = { phase: 'ok', accountId: this.activeAccountId || undefined, startedAt, message: 'no login URL produced — already authenticated?' };
      this.cancel();
      return this.status();
    }
    let qrDataUrl: string | undefined
    try {
      const qrcode = (await import('qrcode')) as unknown as { toDataURL: (t: string, o?: { width?: number; margin?: number }) => Promise<string> }
      qrDataUrl = await qrcode.toDataURL(url, { width: 220, margin: 1 })
    } catch {
      // ignore qr generation error
    }
    if (seq !== this.beginSeq) return this.status();
    this.state = { phase: 'pending', accountId: this.activeAccountId || undefined, url, qrDataUrl, startedAt, expiresAt: startedAt + 120_000 };
    return this.status();
  }

  /** Pipe the pasted authorization code into the waiting probe. */
  async submitCode(code: string): Promise<AuthStatus> {
    if (this.state.phase !== 'pending' || !this.probe) {
      this.state = { phase: 'failed', message: 'no pending login — run /agy auth first' };
      return this.status();
    }
    if (this.state.expiresAt && Date.now() > this.state.expiresAt) {
      this.state = { phase: 'failed', message: 'login window expired — restart with /agy auth' };
      this.cancel();
      return this.status();
    }
    this.state = { ...this.state, phase: 'submitting' };
    const proc = this.probe;
    try {
      proc.child.stdin?.write(code.trim() + '\n');
    } catch {
      this.state = { phase: 'failed', message: 'probe stdin closed' };
      return this.status();
    }
    let settleTimer: NodeJS.Timeout | null = null;
    const outcome = await Promise.race([
      proc.outcome,
      new Promise<null>((resolve) => {
        settleTimer = setTimeout(() => resolve(null), CODE_SETTLE_MS);
      }),
    ]);
    if (settleTimer !== null) clearTimeout(settleTimer);
    if (outcome === null) {
      this.state = { phase: 'failed', message: 'timed out waiting for agy to finish the exchange' };
      this.cancel();
      return this.status();
    }
    const tail = outcome.stdout + outcome.stderrTail;
    if (outcome.code === 0 && !looksLikeAuthFailure(tail)) {
      this.signedInCache = { value: true, at: Date.now() };
      this.state = { phase: 'ok', message: 'authenticated' };
    } else {
      this.signedInCache = { value: false, at: Date.now() };
      this.state = { phase: 'failed', message: outcome.stderrTail.trim() || 'authorization code rejected' };
    }
    this.probe = null;
    return this.status();
  }

  cancelAuth(): AuthStatus {
    this.cancel();
    this.state = { phase: 'signed-out', message: 'login cancelled' };
    return this.status();
  }

  cancel(): void {
    if (this.probe) {
      this.probe.kill('abort');
      this.probe = null;
    }
    if (this.urlTimer) clearTimeout(this.urlTimer);
    this.urlTimer = null;
    // Resolve a pending begin() instead of dropping its resolver: the HTTP
    // route awaits that promise, and a dropped waiter left
    // /plugins/agy-link/auth hanging forever after a cancel during the
    // URL wait. null = "no URL" and begin() reports "already authenticated?".
    const waiter = this.urlWaiter;
    this.urlWaiter = null;
    waiter?.(null);
  }

  dispose(): void {
    this.cancel();
    this.state = { phase: 'idle' };
  }
}
