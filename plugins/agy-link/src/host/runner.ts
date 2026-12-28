// Process runner facade (spec ADR-3): every request spawns a short-lived
// `agy -p` process as its own process group; abort and watchdog kill the
// whole tree (agy re-spawns exec children). stderr is captured as a tail
// for error attribution; stdout is streamed line-by-line to the caller.
//
// Phase 5h moved the implementation into src/runtime/agy/:
//   console.ts   console code-page decoding
//   bin.ts       executable discovery, cmd shims, version parsing
//   env.ts       isolated HOME / proxy / quiet env
//   process.ts   spawn, stdin, watchdog, kill tree, outcome
// The exports and signatures below are unchanged.
export {
  consoleOutputEncoding,
  decodeConsoleLine,
} from '../runtime/agy/console.ts'
export {
  agyBinCandidates,
  agyBinDiagnostics,
  binCandidates,
  compareVersions,
  isCmdShim,
  MIN_AGY_VERSION,
  parseVersion,
  resolveAgyBin,
  windowsQuote,
  type AgyBinDiagnostics,
} from '../runtime/agy/bin.ts'
export {
  linuxDbusDisabledEnv,
  nodeScriptEnv,
  proxyEnvFor,
  withAgyQuietEnv,
} from '../runtime/agy/env.ts'
export {
  ARGV_PROMPT_LIMIT,
  buildStreamInputLine,
  probeProcess,
  shouldUsePromptStdin,
  startAgyProcess,
  stripNulBytes,
  type RunOptions,
  type RunOutcome,
  type RunningProcess,
} from '../runtime/agy/process.ts'
