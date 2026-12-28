// Top-level `/atw` command — mirrors agy's native `/btw <question>` experience
// without colliding with community `/btw` plugins.
//
// In GUI mode (`webServer` active and no `--wait`/`--print` flag), `/atw <question>`
// launches the streaming read-only side question in BtwService and returns
// immediately so DSH's composer never freezes while the answer streams inside
// the dismissible BtwDock card above the composer. In headless mode or with
// `--wait`, it awaits completion and prints the full answer directly.
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { BtwService } from '../features/btw/service.ts'

export interface BtwCommandDeps {
  btw: () => BtwService
  isWebActive?: () => boolean
}

export interface ParsedBtwArgs {
  action: 'ask' | 'open' | 'copy' | 'clear' | 'dismiss' | 'help'
  question: string
  wait: boolean
  newThread: boolean
  model?: string
  effort?: string
}

const HELP = [
  '**/atw**: ask a read-only side question without interrupting the main turn or writing to the main session history',
  '- `/atw <question>`: ask a side question (works while the main turn runs, the answer streams into the `/atw` card above the composer)',
  '- `/atw`: open or return to this session\'s `/atw` card',
  '- `/atw --new <question>`: start a new side thread (without the previous `/atw` context)',
  '- `/atw --wait <question>`: wait for the full answer and print it in the command result',
  '- `/atw --model <id> --effort <low|medium|high> <question>`: use another model or effort this time',
  '- `/atw copy`: print the full current `/atw` answer',
  '- `/atw dismiss` / `/atw clear`: close the card / clear this session\'s `/atw` history',
  '- `/atw help`: show this help',
].join('\n')

function ok(text?: string): CommandResult {
  return text === undefined ? { kind: 'success' } : { kind: 'success', text }
}

function err(text: string): CommandResult {
  return { kind: 'error', text }
}

export function parseBtwArgs(raw: string): ParsedBtwArgs {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { action: 'open', question: '', wait: false, newThread: false }
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  const first = tokens[0]!.toLowerCase()
  if (tokens.length === 1) {
    if (first === 'help' || first === '--help' || first === '-h') {
      return { action: 'help', question: '', wait: false, newThread: false }
    }
    if (first === 'copy') return { action: 'copy', question: '', wait: false, newThread: false }
    if (first === 'clear') return { action: 'clear', question: '', wait: false, newThread: false }
    if (first === 'dismiss' || first === 'close') return { action: 'dismiss', question: '', wait: false, newThread: false }
  }

  let wait = false
  let newThread = false
  let model: string | undefined
  let effort: string | undefined
  const rest: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok === '--wait' || tok === '--print' || tok === '-p') {
      wait = true
    } else if (tok === '--new') {
      newThread = true
    } else if (tok === '--model' && i + 1 < tokens.length) {
      model = tokens[++i]
    } else if (tok === '--effort' && i + 1 < tokens.length) {
      effort = tokens[++i]
    } else {
      rest.push(tok)
    }
  }
  const question = rest.join(' ').trim()
  return {
    action: question === '' ? 'open' : 'ask',
    question,
    wait,
    newThread,
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
  }
}

function sessionIdOf(invocation?: CommandInvocation): string {
  const id = invocation?.agent?.id
  return id === undefined || id === null || String(id).trim() === '' ? 'global' : String(id)
}

export function btwCommandDefinition(deps: BtwCommandDeps): CommandDefinition {
  return {
    name: 'atw',
    description: 'Ask Antigravity a read-only side question without interrupting the main turn or adding to its history (/atw <question>)',
    input: { hint: '<question> | copy | clear | help' },
    handler: async (invocation) => handleBtwCommand(deps, invocation),
  }
}

async function handleBtwCommand(deps: BtwCommandDeps, invocation?: CommandInvocation): Promise<CommandResult> {
  const parsed = parseBtwArgs(invocation?.rawInput ?? '')
  const btw = deps.btw()
  const sessionId = sessionIdOf(invocation)

  switch (parsed.action) {
    case 'help':
      return ok(HELP)
    case 'clear':
      btw.clear(sessionId)
      return ok('Cleared `/atw` side questions for this session.')
    case 'dismiss':
      btw.dismiss(sessionId, false)
      return ok('Dismissed `/atw` card.')
    case 'copy': {
      const view = btw.view(sessionId)
      const cur = view.entries[view.activeIndex] ?? view.entries[view.entries.length - 1]
      if (!cur || cur.answer.trim() === '') {
        return err('No `/atw` answer available in this session yet.')
      }
      return ok(cur.answer)
    }
    case 'open': {
      const view = btw.view(sessionId)
      if (view.threads.length > 0) {
        btw.dismiss(sessionId, true)
        return ok('Opened `/atw` card.')
      }
      if (deps.isWebActive?.()) {
        btw.dismiss(sessionId, true)
        return ok('Opened `/atw` card.')
      }
      return err('Usage: /atw <side question>')
    }
    case 'ask': {
      const hasExisting = btw.view(sessionId).threads.length > 0
      const req = {
        sessionId,
        question: parsed.question,
        followUp: !parsed.newThread && hasExisting,
        newThread: parsed.newThread,
        ...(parsed.model !== undefined ? { model: parsed.model } : {}),
        ...(parsed.effort !== undefined ? { effort: parsed.effort } : {}),
      }
      if (!parsed.wait && deps.isWebActive?.()) {
        btw.start(req)
        return ok(parsed.question)
      }
      const entry = await btw.ask(req)
      if (entry.status === 'aborted') return err('Side question aborted.')
      if (entry.status === 'error') return err(`Side question failed: ${entry.error ?? 'unknown error'}`)
      return ok(`**Side Answer (\`/atw\`)**\n\n${entry.answer}`)
    }
  }
}
