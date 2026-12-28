// /agy auth, auth-status and auth-code: sign in through the official `agy login`.
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'

export async function handleAuth(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  const { sub, parts } = ctx
  const auth = deps.auth?.()
  if (!auth) return err('auth flow not available')

  if (sub === 'auth') {
    const st = await auth.begin(undefined, deps.cfg().proxyUrl || undefined)
    if (st.phase === 'pending' && st.url) {
      return ok([
        '**Open this URL to sign in to Antigravity:**',
        '',
        st.url,
        '',
        'Then run `/agy auth-code <authorization code>`.',
      ].join('\n'))
    }
    if (st.phase === 'ok') return ok('agy is already signed in.')
    return err(`failed to start agy login (${st.message ?? 'unknown error'})`)
  }

  if (sub === 'auth-status') {
    const st = await auth.resolvedStatus()
    if (st.phase === 'ok') return ok('agy is signed in.')
    if (st.phase === 'signed-out') return ok('agy is not signed in. Run `/agy auth`.')
    if (st.phase === 'failed') return err(`Login failed (${st.message ?? 'unknown error'}).`)
    if (st.phase === 'pending' || st.phase === 'submitting') return ok('Login in progress.')
    return ok('Login state unknown.')
  }

  if (sub === 'auth-code') {
    const code = parts.slice(1).join(' ').trim().replace(/^(['"])(.*)\1$/, '$2').trim()
    if (code === '') return err('usage: /agy auth-code <authorization code>')
    const st = await auth.submitCode(code)
    if (st.phase === 'ok') {
      deps.notifyPicker?.()
      return ok('Signed in to Antigravity.')
    }
    return err(`login failed (${st.message ?? 'unknown error'})`)
  }

  return err(`Unknown auth command \`${sub}\`.`)
}
