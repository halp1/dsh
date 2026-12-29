import { bindings, defineConfig, exports } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'dsh-heartbeat',
    compatibilityDate: '2026-12-17',
    entrypoint,
    workersDev: true,
    previewUrls: false,
    env: {
      HEARTBEAT_TOKEN: bindings.secret(),
    },
    exports: {
      Heartbeat: exports.durableObject({ storage: 'sqlite' }),
    },
    observability: {
      // Traces would record push endpoints, and invocation logs would record incoming requests.
      logs: { enabled: true, invocationLogs: false },
      traces: { enabled: false },
    },
  },
})
