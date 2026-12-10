import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

// The workspace typechecks against the `catalog:dsh` host version, which can lag
// the host that actually runs the plugin. Exports the running host has removed
// still typecheck here and only fail at render time, so name them explicitly.
// Source: dsh docs/upgrade-guide/v0.2.2-alpha.2/css-anchored-menus/guide.md.
const REMOVED_HOST_APIS = ['useAnchoredPosition', 'AnchoredPositionOptions', 'getAnchorRect']

const require = createRequire(import.meta.url)
const root = dirname(require.resolve('dsh-plugin-subscriptions/package.json'))

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const nested = await Promise.all(entries.map(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return Promise.resolve(/\.tsx?$/.test(entry.name) ? [path] : [])
  }))
  return nested.flat()
}

test('client source uses no host API removed by the running dsh', async () => {
  const offenders: string[] = []
  for (const file of await sourceFiles(join(root, 'src'))) {
    const text = await readFile(file, 'utf8')
    for (const name of REMOVED_HOST_APIS) {
      if (new RegExp(`\\b${name}\\b`).test(text)) offenders.push(`${file.slice(root.length + 1)}: ${name}`)
    }
  }
  assert.deepEqual(offenders, [])
})
