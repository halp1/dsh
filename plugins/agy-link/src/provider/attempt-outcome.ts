// Credential-slot dispatch + the async outcome closure for one agy attempt.
//
// Split out of AgyAdapter.streamAttempt. Dispatch is an async generator
// because it yields session-visible queue notices while waiting; the outcome
// closure runs detached (exactly like the former inline `void (async () => …)`),
// waits for the child, flushes the parser, classifies the failure and calls
// finalizeAttempt.
import { LlmError, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { withRunLogTail } from './failure-log-tail.ts'
import {
  Err,
  extractAgyFailureBanner,
  extractAgyQuotaBanner,
  isAgyFailureBanner,
  isHardQuotaResultError,
  isTransportFailure,
  looksLikeAuthFailure,
  looksLikeAuthVerificationJitter,
  looksLikeRateLimit,
  looksLikeTosViolation,
  networkRetryDelayMs,
  TrailingBannerTracker,
  type AgyEvent,
  type PluginConfig,
} from '../common/types.ts'
import { isGeminiKeyAccountId } from '../common/pool-types.ts'
import type { LiveQuotaFailoverState } from './quota-failover.ts'
import { readAgyRunLogText, type AgyLogSnapshot } from '../host/agy-log.ts'
import { IDLE_GRACE_NO_REPLY_NOTICE, recoverFinalReply } from './idle-grace-reply.ts'
import type { RunRecording } from '../host/recording.ts'
import type { StreamJsonParser } from '../host/parser.ts'
import type { RunningProcess } from '../runtime/agy/process.ts'
import { markRequestDone } from '../runtime/agy/reaper.ts'
import { detectSystemProxy } from '../runtime/net/system-proxy.ts'
import { classifyFailure, type AttemptFailure } from './failure.ts'
import { finalizeAttempt } from './finalize.ts'
import { StatusNoticeBlock, awaitWithNotices } from './notices.ts'
import {
  abortableDelay,
  brief,
  buildSpawnArgs,
  createAttemptRecorder,
  createAttemptSlot,
  orchestratorSettingsCoveredByAcp,
  resolveEffectiveAgySettings,
  sanitizeAndTrimPrompt,
  type AttemptDeps,
  type AttemptInput,
  type AttemptRecorder,
  type AttemptSlot,
  type SpawnPlan,
} from './attempt.ts'
import { startAttemptProcess, type SpawnedAttempt } from './attempt-spawn.ts'

/**
 * Acquire the concurrency semaphore. Yields session-visible queue notices while
 * waiting and clears the in-flight marker if the wait is aborted.
 */
export async function* dispatchCredentialSlot(
  deps: AttemptDeps,
  input: AttemptInput,
  noticeBlock?: StatusNoticeBlock,
): AsyncGenerator<StreamChunk, AttemptSlot, void> {
  const { sessionKey, prompt } = input
  const block = noticeBlock ?? new StatusNoticeBlock()
  const ownBlock = noticeBlock === undefined
  let release: (() => void) | null = null
  // Set when the caller abandons this generator while the wait is suspended.
  // A grant that lands afterwards has nobody to release it, so it is handed back.
  let abandonedDuringDispatch = false
  let dispatchSettled = false
  try {
    const pendingConcurrencySlot = deps.acquire(input.signal)
    void pendingConcurrencySlot.then(
      (late) => {
        if (abandonedDuringDispatch) {
          try {
            late()
          } catch {
            // best-effort
          }
        }
      },
      () => {},
    )
    release = yield* awaitWithNotices(pendingConcurrencySlot, {
      intervalMs: 20_000,
      escalate: 3,
      maxIntervalMs: 9 * 60_000,
      notice: (waitedMs) =>
        '[agy] waiting for a free agy slot: other sessions are running (' +
        Math.max(1, Math.round(waitedMs / 60_000)) + 'm elapsed).',
      noticeBlock: block,
    })
    dispatchSettled = true
  } catch (e) {
    dispatchSettled = true
    deps.clearInFlightPrompt(sessionKey, prompt)
    if (input.signal?.aborted) {
      throw new LlmError('request aborted while waiting for an agy slot', Err.AGY_ERROR)
    }
    throw e
  } finally {
    if (!dispatchSettled) abandonedDuringDispatch = true
  }
  if (ownBlock) yield* block.close()
  return createAttemptSlot(release)
}

function trailingAgyFailureBanner(rec: RunRecording): string | null {
  const tracker = new TrailingBannerTracker()
  for (let i = 0; i < rec.length; i++) {
    const ev = rec.eventAt(i)
    if (ev && ev.kind !== 'result') tracker.note(ev)
  }
  return tracker.current
}

/** Evidence + failure for one settled run (pure classification inputs). */
function classifyRun(input: {
  cfg: PluginConfig
  outcome: Awaited<RunningProcess['outcome']>
  parser: StreamJsonParser
  rec: RunRecording
  runLogHome: string
  runLogsBefore: AgyLogSnapshot
  quotaFailover: LiveQuotaFailoverState | null
}): { failure: AttemptFailure | null; rawErrText: string; runLogText: string; silentTimeout: boolean } {
  const { cfg, outcome, parser, rec, runLogHome, runLogsBefore, quotaFailover } = input
  // A result envelope the mapper will finish on: ok, or an error that still
  // carries a usable response (excluding terminal TOS_VIOLATION and hard quota
  // refusals, which must enter classifyFailure to cool down & rotate).
  const r = rec.getResultEvent()
  const u = rec.lastUsage ?? rec.finalUsage({})
  const zeroUsageTos =
    r !== null
    && (u?.input_tokens ?? 0) === 0
    && (u?.output_tokens ?? 0) === 0
    && looksLikeTosViolation(r.response)
  const errorResponseTos = r !== null && !r.ok && looksLikeTosViolation(r.response)
  const errorResponseHardQuota = r !== null && isHardQuotaResultError(r.ok, r.error, r.response)
  const errorResponseFailureBanner = r !== null
    ? (extractAgyFailureBanner(r.response) ?? (!r.ok && r.error && isAgyFailureBanner(r.error) ? r.error : undefined))
    : undefined
  const failureBanner = errorResponseFailureBanner ?? trailingAgyFailureBanner(rec) ?? undefined
  const liveQuota = quotaFailover !== null
  const consumable =
    !liveQuota && r !== null && (r.ok || r.response !== '') && !zeroUsageTos && !errorResponseTos && !errorResponseHardQuota && failureBanner === undefined
  const runLogText = readAgyRunLogText(runLogHome, runLogsBefore)
  const logQuotaHint =
    !consumable && !liveQuota
      ? runLogText
          .split(/\r?\n/)
          .filter((l) => /(?:errorreport\.go|session\.go).*?(?:RESOURCE_EXHAUSTED|Individual quota reached|QUOTA_EXHAUSTED)/i.test(l))
          .slice(-2)
          .join(' ')
      : ''
  // Error classification scans ONLY stderr, result error fields, non-consumable
  // error responses, live quota triggers, and narrow errorreport/session log lines.
  const rawErrText = [
    outcome.stderrTail,
    parser.stats.lastResultError,
    !consumable && r && (!r.ok || zeroUsageTos || errorResponseHardQuota)
      ? (r.error ?? (errorResponseHardQuota ? (extractAgyQuotaBanner(r.response) ?? r.response) : r.response))
      : '',
    failureBanner,
    liveQuota ? quotaFailover.rawErrorText : '',
    logQuotaHint,
  ]
    .filter(Boolean)
    .join(' ')
  const isRateLimit = liveQuota || looksLikeRateLimit(rawErrText)
  const keyringJitter = looksLikeAuthVerificationJitter(runLogText)
  const transportFailure = isTransportFailure({
    rawErrText,
    authFailureText: parser.stats.authFailureText ?? '',
    stderrTail: outcome.stderrTail,
    stdoutHead: outcome.stdout,
    runLogText,
  })
  const silentTimeout = !liveQuota && outcome.timedOut === true && outcome.stdout.trim() === ''
  const effOutcome = liveQuota ? { ...outcome, capped: false, timedOut: false, idleGraceTerminated: false } : outcome
  const failure = classifyFailure({
    cfg,
    outcome: effOutcome,
    parser,
    sawAuthFailure: liveQuota ? false : sawAuthFailure(parser, outcome),
    consumable,
    transportFailure: liveQuota ? false : transportFailure,
    keyringJitter: liveQuota ? false : keyringJitter,
    rawErrText,
    isRateLimit,
    silentTimeout,
    ...(failureBanner !== undefined ? { failureBanner } : {}),
  })
  if (failure && liveQuota && failure.code === Err.RATE_LIMIT && parser.stats.lastResultError === undefined && outcome.stderrTail === '') {
    failure.message = 'Google Antigravity quota / rate limit reached (subagent/tool): ' + quotaFailover.errorText
  }
  return { failure: withRunLogTail(failure, runLogText), rawErrText, runLogText, silentTimeout }
}

function sawAuthFailure(parser: StreamJsonParser, outcome: { stderrTail: string }): boolean {
  if (parser.stats.sawAuthFailure) return true
  if (looksLikeAuthFailure(outcome.stderrTail)) return true
  if (parser.stats.lastResultError && looksLikeAuthFailure(parser.stats.lastResultError)) return true
  return false
}

export interface OutcomeContext extends SpawnedAttempt {
  recorder: AttemptRecorder
  slot: AttemptSlot
  spawn: SpawnPlan
}

/**
 * The concurrent outcome closure: wait for the child, release the slot, flush
 * the parser, classify the failure, settle the recording, and finalize.
 * Ordering matches the former inline closure exactly.
 */
export async function handleAttemptOutcome(
  deps: AttemptDeps,
  input: AttemptInput,
  ctx: OutcomeContext,
): Promise<void> {
  const { recorder, slot, spawn, runLogHome, runLogsBefore } = ctx
  const { rec, parser } = recorder
  const { cfg, sessionKey } = input
  const outcome = await ctx.proc.outcome
  slot.releaseOnce()
  recorder.flushTracker()
  recorder.stop()
  deps.unregisterActiveRun(sessionKey, rec)
  deps.clearInFlightPrompt(sessionKey, spawn.prompt)
  recorder.drain(input.agyOnEvent)
  const quotaFailover = recorder.quotaFailover()
  const cooledInLiveFamilies = recorder.cooledInLiveFamilies()
  const conversationId = recorder.conversationId()
  if (!rec.hasConsumableResult && outcome.idleGraceTerminated && quotaFailover === null) {
    // The idle reaper can end a turn whose answer agy already wrote to its own
    // transcript but had not flushed as a stdout step — or agy may flush an
    // empty error `result` (`ok: false, response: ''`) on SIGTERM, which
    // EventMapper skips without finishing. Checking `hasConsumableResult`
    // (not bare `hasResult`) ensures a usable reply or notice is always
    // appended so the span finishes cleanly instead of falling into
    // `INVALID_OUTPUT: agy stream ended without a result event`.
    const recovered = conversationId === null ? '' : recoverFinalReply(conversationId, rec.accountHome)
    const synthResult: AgyEvent = {
      kind: 'result',
      conversationId: conversationId ?? '',
      ok: true,
      response: recovered === '' ? IDLE_GRACE_NO_REPLY_NOTICE : recovered,
      usage: rec.finalUsage({}),
      raw: {},
    }
    rec.append(synthResult)
    input.agyOnEvent?.(synthResult)
  }
  const { failure, rawErrText, runLogText, silentTimeout } = classifyRun({
    cfg,
    outcome,
    parser,
    rec,
    runLogHome,
    runLogsBefore,
    quotaFailover,
  })
  // Transport failures carry their own backoff. DSH's generic schedule
  // (2s, doubling) cannot outlast an egress outage: the streak resets on
  // success and on any non-transport failure, so only a sustained outage
  // escalates.
  if (failure !== null) {
    if (failure.code === Err.NETWORK || failure.code === Err.OVERLOADED) {
      failure.retryAfterMs = networkRetryDelayMs(deps.noteNetworkFailure(sessionKey))
    } else {
      deps.clearNetworkStreak(sessionKey)
    }
  }
  // Finalize cooldowns, account rotation, and bindings BEFORE waking driveSpan via rec.settle().
  const superseded = deps.isSuperseded(sessionKey, rec)
  try {
    await finalizeAttempt({
      rec,
      outcome,
      failure,
      store: deps.store,
      ...(deps.pool === undefined ? {} : { pool: deps.pool }),
      ...(deps.geminiKeys === undefined ? {} : { geminiKeys: deps.geminiKeys }),
      ...(input.account === undefined ? {} : { account: input.account }),
      family: input.family,
      ...(input.routeTier === undefined ? {} : { routeTier: input.routeTier }),
      persistBinding: input.persistBinding,
      sessionAccountKey: input.sessionAccountKey,
      ...(input.binding === undefined ? {} : { binding: input.binding }),
      conversationId,
      cwd: input.binding?.cwd || input.workspaceRoot,
      messages: input.messages,
      model: input.model,
      activeModel: input.activeModel,
      superseded,
      systemWatermarks: input.systemWatermarks,
      newlySentImageIds: input.newlySentImageIds,
      rawErrText, runLogText, silentTimeout, sessionKey,
      quotaFailover, useG1CreditsGlobal: cfg.useG1Credits, cooledInLiveFamilies,
      clearNetworkStreak: (key) => deps.clearNetworkStreak(key),
      dropFailoverBudget: (key) => deps.dropFailoverBudget(key),
      clearRateLimitFailover: (key) => deps.clearRateLimitFailover(key),
      sharesSingleEgress: () => deps.sharesSingleEgress(),
      ...(deps.onRun === undefined ? {} : { onRun: deps.onRun }),
      ...(deps.log === undefined ? {} : { log: deps.log }),
    })
    // The run settled on `input.account`: refresh just that account so the panel
    // stops showing the pre-turn snapshot (throttled host-side).
    if (input.account !== undefined) deps.onAccountUsed?.(input.account.id, input.family)
  } finally {
    // Post-request reap: the CLI child may outlive the result (daemons it
    // spawned keep stdout open). Mark the request done so the shared reaper can
    // take it AFTER its grace window; never kill here — a background task may
    // still be writing its completion notice, and `untrack` happens on exit.
    if (cfg.agyReaper && ctx.proc?.child?.pid !== undefined) {
      markRequestDone(ctx.proc.child.pid)
    }
    rec.settle(failure)
    if (!input.isAux && sessionKey !== '') {
      deps.backgroundObserver?.onAttemptSettled?.({
        sessionKey,
        conversationId,
        ...(rec.accountHome === undefined ? {} : { accountHome: rec.accountHome }),
        transport: 'cli',
        recording: rec,
        failure,
        superseded,
      })
    }
  }
}

/**
 * Run one attempt: recorder → slot dispatch → spawn → concurrent outcome.
 * Returns the recording whose spans driveSpan consumes. Yields the dispatch
 * queue notices; the outcome closure runs detached exactly as before.
 */
export async function* runAgyAttempt(
  deps: AttemptDeps,
  input: AttemptInput,
  noticeBlock?: StatusNoticeBlock,
): AsyncGenerator<StreamChunk, RunRecording, void> {
  // Trim/sanitize the prompt BEFORE waiting for the slot so trim warnings log
  // deterministically and dispatch sees the exact NUL-sanitized prompt.
  const sanitizedPrompt = sanitizeAndTrimPrompt(input.prompt, input.cfg, deps.log)
  const attemptInput: AttemptInput = { ...input, prompt: sanitizedPrompt }
  const slot = yield* dispatchCredentialSlot(deps, attemptInput, noticeBlock)
  const effectiveAgySettings = resolveEffectiveAgySettings(attemptInput)
  // Orchestrator-only overrides are written to the account's settings.json by
  // the ACP path itself, so they no longer force the batch CLI (issue #204).
  // Free-form agySettings still do: persisting them would outlive one call.
  const acpCoversSettings = orchestratorSettingsCoveredByAcp(attemptInput)
  if ((attemptInput.transport ?? attemptInput.cfg.transport) === 'acp' && deps.runAcp && !attemptInput.jsonSchema && (!effectiveAgySettings || acpCoversSettings)) {
    const acpRec = await deps.runAcp(deps, attemptInput, slot).catch(() => null)
    if (acpRec !== null) {
      return acpRec
    }
    if (input.binding && !attemptInput.binding) {
      // ACP invalidated the saved conversation. If the prompt omitted system
      // sections that cannot be restored, fail cleanly instead of sending half a prompt.
      if (input.systemWatermarks?.nextSystemHash && !attemptInput.systemWatermarks?.nextSystemHash) {
        slot.releaseOnce()
        deps.clearInFlightPrompt(input.sessionKey, attemptInput.prompt)
        throw new LlmError('Unable to restore the full prompt after ACP session reset', Err.PROCESS_EXIT)
      }
    }
  }
  // Allocate the CLI recorder + conversation snapshot ONLY when CLI actually runs
  // (prevents leaking an unsettled RunRecording on every ACP turn and ensures the
  // recorder binds to the post-failover account).
  const recorder = createAttemptRecorder(deps, attemptInput.cfg, attemptInput.account, attemptInput.binding?.conversationId, true, {
    family: attemptInput.family,
    activeModel: attemptInput.activeModel,
  }, attemptInput.isBackgroundAux === true)
  recorder.setTrackerSession?.(attemptInput.sessionKey)
  const spawn = buildSpawnArgs(attemptInput, recorder.printTimeoutMinutes, deps.log)
  let spawned: Awaited<ReturnType<typeof startAttemptProcess>>
  try {
    spawned = await startAttemptProcess(deps, attemptInput, spawn, recorder, slot)
  } catch (err) {
    recorder.stop()
    recorder.rec.settle({ kind: 'error', code: Err.PROCESS_EXIT, message: 'spawn failed: ' + brief(String(err)) })
    throw err
  }
  void handleAttemptOutcome(deps, attemptInput, { ...spawned, recorder, slot, spawn }).catch((err) => {
    slot.releaseOnce()
    recorder.rec.settle({ kind: 'error', code: Err.PROCESS_EXIT, message: 'internal error: ' + brief(String(err)) })
  })
  return recorder.rec
}