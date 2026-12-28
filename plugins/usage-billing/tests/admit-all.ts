import type { Context } from '@deepseek-ai/cordis'
import type { WebAdmission } from '@deepseek-ai/dsh-host-webserver'

/** Stands in for the login providers, so route tests exercise the plugin's own guards. */
export const admitAll = {
  name: 'test-billing-admission',
  apply(ctx: Context): void {
    ctx.on('webserver/authorize', () => ({ kind: 'allow', peer: { signal: new AbortController().signal } }) as unknown as WebAdmission, { global: true })
  },
}
