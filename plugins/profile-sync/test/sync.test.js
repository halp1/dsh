import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { mergePatches, syncProfiles } from '../src/sync.js'

const isShared = (id, name) => ['web', 'model'].includes(id) || name === '@deepseek-ai/dsh-mcp-client'
const merge = (sourceText, targetText, base, oneWay) => mergePatches({ sourceText, targetText, base, isShared, oneWay })
const json = (text) => parse(text, { logLevel: 'silent' })

const SOURCE = `# keep me
- id: ui-theme
  config: { dark: true }
- insert:
    - id: mcp-a
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        token: !!js 'process.env.TOKEN'
    - id: ui-only
      name: some-ui
- id: model
  config: { model: one }
- id: web
  config: { searchProvider: multi-search }
`

test('shares only shared rows, keeps expressions, and settles', () => {
  const first = merge(SOURCE, undefined)
  assert.equal(first.sourceText, undefined)
  assert.match(first.targetText, /token: !!js/)
  assert.deepEqual(json(first.targetText).map((row) => row.id ?? row.insert.map((inner) => inner.id)), [['mcp-a'], 'model', 'web'])

  const second = merge(SOURCE, first.targetText, first.base)
  assert.deepEqual([second.sourceText, second.targetText], [undefined, undefined])
})

test('the edited side wins, the source wins conflicts, and pinned rows never flow back', () => {
  const { targetText, base } = merge(SOURCE, undefined)
  const edited = targetText.replace('model: one', 'model: two')

  const back = merge(SOURCE, edited, base)
  assert.equal(back.targetText, undefined)
  assert.equal(json(back.sourceText).find((row) => row.id === 'model').config.model, 'two')
  assert.match(back.sourceText, /# keep me/)

  const conflict = merge(SOURCE.replace('model: one', 'model: three'), edited, base)
  assert.equal(conflict.sourceText, undefined)
  assert.equal(json(conflict.targetText).find((row) => row.id === 'model').config.model, 'three')

  const pinned = merge(SOURCE, targetText.replace('multi-search', 'auto'), base, ['web'])
  assert.equal(pinned.sourceText, undefined)
  assert.equal(json(pinned.targetText).find((row) => row.id === 'web').config.searchProvider, 'multi-search')
})

test('removals propagate, but a reset target is refilled and bad YAML changes nothing', () => {
  const { targetText, base } = merge(SOURCE, undefined)
  const removed = merge(SOURCE.replace(/ {4}- id: mcp-a[\s\S]*?TOKEN'\n/, ''), targetText, base)
  assert.doesNotMatch(removed.targetText, /mcp-a/)

  const reset = merge(SOURCE, '[]\n', base)
  assert.equal(reset.sourceText, undefined)
  assert.match(reset.targetText, /mcp-a/)

  assert.throws(() => merge(SOURCE, '- id: [', base), /target patch/)
})

test('bundles are linked, follow enable and uninstall, and leave target-only bundles alone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'profile-sync-'))
  try {
    const source = join(root, 'web')
    const target = join(root, 'desktop')
    const manifest = (dependencies, bundles) => JSON.stringify({ dependencies, dsh: { profile: { bundles } } })
    await mkdir(join(source, 'node_modules', 'tool'), { recursive: true })
    await mkdir(target)
    await writeFile(join(source, 'node_modules/tool/package.json'), JSON.stringify({ dsh: { bundle: { patch: 'p.yml' } } }))
    await writeFile(join(source, 'node_modules/tool/p.yml'), '- insert:\n    - id: tool-row\n      name: tool\n')
    await writeFile(join(source, 'cordis.patch.yml'), '- id: tool-row\n  config: { a: 1 }\n')
    await writeFile(join(source, 'package.json'), manifest({ tool: '1', ui: '1' }, ['@deepseek-ai/dsh-base', 'tool', 'ui']))
    await writeFile(join(target, 'package.json'), manifest({ 'ds-bot': '1' }, ['@deepseek-ai/dsh-base', 'ds-bot']))
    const run = () => syncProfiles({ source, target, statePath: join(root, 'state/s.json'), bundles: ['tool'], rows: [], oneWay: [] })
    const read = async () => JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))

    await run()
    assert.deepEqual((await read()).dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'tool', 'ds-bot'])
    assert.equal(JSON.parse(await readFile(join(target, 'node_modules/tool/package.json'), 'utf8')).dsh.bundle.patch, 'p.yml')
    assert.match(await readFile(join(target, 'cordis.patch.yml'), 'utf8'), /tool-row/)
    assert.deepEqual(await run(), { bundlesChanged: false, toTarget: false, toSource: false })

    await writeFile(join(source, 'package.json'), manifest({}, ['@deepseek-ai/dsh-base']))
    await run()
    assert.deepEqual(await read(), { dependencies: { 'ds-bot': '1' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'ds-bot'] } } })
    await assert.rejects(lstat(join(target, 'node_modules/tool')))
  } finally {
    await rm(root, { recursive: true })
  }
})
