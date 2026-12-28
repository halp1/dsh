// Full top-level `a`-prefix command suite mirroring Antigravity CLI slash
// commands & workflows without colliding with DSH core or community plugins.
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { DIRECT_AGY_SLASH_COMMANDS } from '../common/agy-slash-list.ts'
import { PROVIDER_ID } from '../common/types.ts'
import { handleGoal } from './commands/session.ts'
import { err, ok, type CommandContext, type CommandDeps } from './commands/shared.ts'
import { handleCompact, handleFork, handleLearn } from './commands/slash-bridge.ts'

export { DIRECT_AGY_SLASH_COMMANDS }

export interface AgySlashCommandsOpts {
  deps: () => CommandDeps
  armForcedPlan: (sessionId: string) => void
  clearForcedPlan?: (sessionId: string) => void
  planMode?: () => { enter?: (agent: unknown) => unknown } | undefined
}

interface FollowupAgentLike {
  id?: unknown
  options?: { provider?: unknown }
  model?: { current?: () => { provider?: unknown } | null | undefined }
  session?: { requestHeader?: () => { config?: { provider?: unknown } } | null | undefined }
  followup?: (msg: ReturnType<typeof createUserMessage>) => void
}

function resolveAgentProvider(agent: FollowupAgentLike | undefined): string | undefined {
  try {
    const current = agent?.model?.current?.()?.provider
    if (typeof current === 'string' && current !== '') return current
  } catch {
    // Fall through to session header / static options when model selector is unavailable.
  }
  try {
    const header = agent?.session?.requestHeader?.()?.config?.provider
    if (typeof header === 'string' && header !== '') return header
  } catch {
    // Fall through to creation-time options when session header is unavailable.
  }
  const legacy = agent?.options?.provider
  return typeof legacy === 'string' && legacy !== '' ? legacy : undefined
}

const GOAL_CONTROL_ACTIONS = new Set(['status', 'set', 'create', 'edit', 'pause', 'resume', 'complete', 'clear'])

function toCommandContext(sub: string, rawInput: string, invocation?: CommandInvocation): CommandContext {
  const trimmed = rawInput.trim()
  const restParts = trimmed === '' ? [] : trimmed.split(/\s+/).filter(Boolean)
  const parts = [sub, ...restParts]
  return {
    sub,
    arg: parts[1] ?? '',
    parts,
    raw: trimmed === '' ? `/agy ${sub}` : `/agy ${sub} ${trimmed}`,
    ...(invocation ? { invocation } : {}),
  }
}

function validateAgyProvider(agent: FollowupAgentLike | undefined): string | null {
  const provider = resolveAgentProvider(agent)
  if (typeof provider === 'string' && provider !== '' && provider !== PROVIDER_ID) {
    // The DSH command API has no per-session menu filter, so the /a* catalog is
    // always listed. Make the mismatch self-explanatory instead of repeating a
    // terse error: say what happened, why, and the exact next step (issue #241).
    return [
      '**This /a* shortcut needs an Antigravity session.**',
      '',
      `Current session provider: \`${provider}\`. The command was not executed.`,
      '',
      `Switch this session's model to Antigravity (\`${PROVIDER_ID}\`), then run the same command again.`,
      `The \`/agy ...\` commands work in every session; only the \`/a*\` shortcuts require Antigravity.`,
    ].join('\n')
  }
  return null
}

function dispatchUserTurn(
  invocation: CommandInvocation | undefined,
  text: string,
  requireAgy: boolean,
): CommandResult {
  const agent = invocation?.agent as FollowupAgentLike | undefined
  if (!agent || typeof agent.followup !== 'function') {
    return err('No active DSH conversation agent is available to receive this command.')
  }
  if (requireAgy) {
    const mismatch = validateAgyProvider(agent)
    if (mismatch) return err(mismatch)
  }
  const attachments = (invocation?.attachments ?? []) as unknown as Array<{ type: 'image'; attachment: unknown }>
  const msg = createUserMessage({
    content: [{ type: 'text', text }, ...(attachments as never[])],
    source: { kind: 'user' },
  })
  agent.followup(msg)
  return { kind: 'success' }
}

function buildDirectSpec(
  name: string,
  targetCmd: string,
  description: string,
  hint: string,
  requireInput: boolean,
  getDeps: () => CommandDeps,
  transformText?: (raw: string, deps: CommandDeps, invocation?: CommandInvocation) => string | CommandResult,
  onDispatchFailed?: (invocation?: CommandInvocation) => void,
): CommandDefinition {
  return {
    name,
    description,
    input: { hint, images: true },
    handler: async (invocation) => {
      const raw = (invocation.rawInput ?? '').trim()
      if (requireInput && raw === '') return err(`Usage: /${name} ${hint}`)
      if (transformText) {
        const out = transformText(raw, getDeps(), invocation)
        if (typeof out !== 'string') return out
        try {
          const res = dispatchUserTurn(invocation, out, true)
          if (res.kind !== 'success') onDispatchFailed?.(invocation)
          return res
        } catch (e) {
          onDispatchFailed?.(invocation)
          throw e
        }
      }
      const line = raw !== '' ? `/${targetCmd} ${raw}` : `/${targetCmd}`
      return dispatchUserTurn(invocation, line, true)
    },
  }
}

function formatSwarmForward(raw: string, deps: CommandDeps): string {
  const notes = ['dsh-agy-link: keep worker concurrency compact under shared credential slots.']
  if (!deps.cfg().backgroundWakeup) {
    notes.push('backgroundWakeup is off — enable `/agy wakeup on` if detached workers should auto-wake this session.')
  }
  return `/swarm ${raw}\n\n[${notes.join(' ')}]`
}

function formatScheduleForward(raw: string, deps: CommandDeps): string {
  if (deps.cfg().backgroundWakeup) return `/schedule ${raw}`
  return `/schedule ${raw}\n\n[dsh-agy-link: backgroundWakeup is off — enable \`/agy wakeup on\` so scheduled timers can wake this session across turns.]`
}

function formatRawCmd(raw: string, deps: CommandDeps): string | CommandResult {
  if (raw === '' || /^list$/i.test(raw) || /^--help$/i.test(raw) || /^help$/i.test(raw)) {
    const cmds = deps.acpStatus?.().availableCommands ?? []
    if (cmds.length === 0) {
      return ok('**/acmd** — Pass any Antigravity slash command directly into this conversation.\nUsage: `/acmd </command args>` (or `/acmd command args`). No live ACP command list captured yet.')
    }
    const lines = cmds.map((c) => `- \`/${c.name}\`${c.inputHint ? ` \`${c.inputHint}\`` : ''}${c.description ? ` — ${c.description}` : ''}`)
    return ok(['**Advertised ACP Commands (`agy`)**', ...lines].join('\n'))
  }
  const normalized = raw.startsWith('/') ? raw : `/${raw}`
  const m = /^(\/[a-z][a-z0-9_-]*)(?:[ \t]+([\s\S]*))?$/i.exec(normalized)
  if (!m) {
    return err('Invalid slash command syntax. Expected `/acmd </command> [args]` (single-segment command name).')
  }
  return normalized
}

async function handleAgoalCommand(deps: CommandDeps, invocation?: CommandInvocation): Promise<CommandResult> {
  const raw = (invocation?.rawInput ?? '').trim()
  if (raw === '') return handleGoal(deps, toCommandContext('goal', 'status', invocation))
  const firstWord = (raw.split(/\s+/)[0] ?? '').toLowerCase()
  if (GOAL_CONTROL_ACTIONS.has(firstWord)) {
    const res = handleGoal(deps, toCommandContext('goal', raw, invocation))
    if (res.kind !== 'success' || (firstWord !== 'set' && firstWord !== 'create')) return res
    const objective = raw.replace(/^(?:set|create)\s+/i, '').trim()
    const agent = invocation?.agent as FollowupAgentLike | undefined
    if (objective !== '' && typeof agent?.followup === 'function') {
      return dispatchUserTurn(invocation, objective, false)
    }
    return res
  }
  const createRes = handleGoal(deps, toCommandContext('goal', `set ${raw}`, invocation))
  if (createRes.kind !== 'success') return createRes
  const agent = invocation?.agent as FollowupAgentLike | undefined
  if (typeof agent?.followup === 'function') {
    return dispatchUserTurn(invocation, raw, false)
  }
  return createRes
}

/** Register the full `a`-prefix Antigravity command catalog (except `/atw`, owned by btw-command). */
export function agySlashCommandDefinitions(opts: AgySlashCommandsOpts): CommandDefinition[] {
  const { deps, armForcedPlan, clearForcedPlan, planMode } = opts
  return [
    buildDirectSpec('aplan', 'plan', 'Antigravity read-only planning: draft a plan with file writes disabled for this turn (/aplan [task])', '[planning goal]', false, deps, (raw, _d, inv) => {
      const agent = inv?.agent as FollowupAgentLike | undefined
      if (!agent || typeof agent.followup !== 'function') {
        return err('No active DSH conversation agent is available to receive this command.')
      }
      const mismatch = validateAgyProvider(agent)
      if (mismatch) return err(mismatch)
      const sid = inv?.agent?.id ? String(inv.agent.id) : ''
      if (sid !== '') armForcedPlan(sid)
      try { if (inv?.agent) planMode?.()?.enter?.(inv.agent) } catch { /* host optional */ }
      return raw !== '' ? `/plan ${raw}` : '/plan'
    }, (inv) => {
      const sid = (inv?.agent as FollowupAgentLike | undefined)?.id
      if (sid !== undefined && String(sid) !== '') clearForcedPlan?.(String(sid))
    }),
    {
      name: 'agoal',
      description: 'Antigravity long-running goal: create one and start its first round, or control it with status/pause/resume/complete (/agoal <goal>)',
      input: { hint: '<goal description> | status | pause | resume | complete | clear', images: true },
      handler: (invocation) => handleAgoalCommand(deps(), invocation),
    },
    buildDirectSpec('agrill', 'grill-me', 'Antigravity design grilling (/grill-me): answer probing questions to align on a plan (/agrill [topic])', '[topic or decision scope]', false, deps),
    buildDirectSpec('aboost', 'boost', 'Antigravity boost (/boost): deep thinking, multiple perspectives, and strict verification (/aboost [task])', '[complex task]', false, deps),
    buildDirectSpec('aswarm', 'swarm', 'Antigravity swarm (/swarm): split work into parallel subtasks and start right away (/aswarm <task>)', '<task description>', true, deps, formatSwarmForward),
    buildDirectSpec('ateamwork', 'teamwork', 'Antigravity teamwork (/teamwork): run a large project with multiple agents on a shared board (/ateamwork <task>)', '<project task>', true, deps),
    buildDirectSpec('aschedule', 'schedule', 'Antigravity scheduled tasks (/schedule): set a timer or recurring check (/aschedule <instruction>)', '<schedule description>', true, deps, formatScheduleForward),
    buildDirectSpec('abrowser', 'browser', 'Antigravity browser automation (/browser): interact with, scrape, and verify web pages (/abrowser <task>)', '<web task>', true, deps),
    buildDirectSpec('acmd', 'acmd', 'Run any native Antigravity slash command (/acmd </command args> | list)', '</command [args]> | list', false, deps, formatRawCmd),
    {
      name: 'acompact',
      description: 'Compact the Antigravity session: summarize it and reset the agy session binding (/acompact [focus])',
      input: { hint: '[focus to keep]' },
      handler: (invocation) => handleCompact(deps(), toCommandContext('compact', invocation.rawInput ?? '', invocation)),
    },
    {
      name: 'afork',
      description: 'Fork or rewind the Antigravity session: save, list, switch, or start branches (/afork [list|restore <id>|<question>])',
      input: { hint: '[list | restore <id> | question to explore]' },
      handler: (invocation) => handleFork(deps(), toCommandContext('fork', invocation.rawInput ?? '', invocation)),
    },
    {
      name: 'alearn',
      description: 'Distill conventions from this Antigravity session and optionally write them to .agents/ (/alearn [--apply] [focus])',
      input: { hint: '[--apply] [focus]' },
      handler: (invocation) => handleLearn(deps(), toCommandContext('learn', invocation.rawInput ?? '', invocation)),
    },
  ]
}
