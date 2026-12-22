import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readlink, realpath, rm, symlink } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { Document, isMap, isSeq, parseDocument } from 'yaml'

const PATCH = 'cordis.patch.yml'
const MANIFEST = 'package.json'
const MCP_CLIENT = '@deepseek-ai/dsh-mcp-client'
const JS_TAG = { tag: 'tag:yaml.org,2002:js', resolve: (value) => value }
const SLOT = { insert: 'insert:', override: 'override:' }

async function readOptional(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

function parsePatch(text, path) {
  const doc = parseDocument(text ?? '[]\n', { customTags: [JS_TAG] })
  if (doc.errors.length > 0) throw new Error(`${path}: ${doc.errors[0].message}`)
  if (!isSeq(doc.contents)) throw new Error(`${path}: expected a YAML sequence`)
  return doc
}

/** Collect the shared rows of one patch, keyed by how the row is declared. */
function collect(doc, isShared) {
  const found = new Map()
  const add = (key, seq, node) => {
    const list = found.get(key) ?? []
    list.push({ seq, node })
    found.set(key, list)
  }
  for (const item of doc.contents.items) {
    if (!isMap(item)) continue
    const inserted = item.get('insert')
    if (isSeq(inserted)) {
      for (const row of inserted.items) {
        if (isMap(row) && isShared(row.get('id'), row.get('name'))) add(SLOT.insert + row.get('id'), inserted, row)
      }
    } else if (isShared(item.get('id'), item.get('name'))) {
      add(SLOT.override + item.get('id'), doc.contents, item)
    }
  }
  return found
}

/** Hash the effective content of a row, so comments and layout never count as a change. */
function digest(entries) {
  if (entries === undefined) return null
  const text = entries.map(({ node }) => {
    const copy = node.clone()
    copy.commentBefore = undefined
    copy.spaceBefore = false
    return JSON.stringify(copy.toJSON()) + [...String(new Document(copy)).matchAll(/!!js/g)].length
  }).join('\n')
  return createHash('sha256').update(text).digest('hex')
}

function removeRows(entries) {
  for (const { seq, node } of entries ?? []) seq.items.splice(seq.items.indexOf(node), 1)
}

function copyRows(doc, key, entries) {
  doc.contents.flow = false
  const nodes = entries.map(({ node }) => node.clone())
  if (key.startsWith(SLOT.override)) {
    doc.contents.items.push(...nodes)
    return
  }
  let group = doc.contents.items.find((item) => isMap(item) && !item.has('id') && isSeq(item.get('insert')))
  if (group === undefined) {
    group = doc.createNode({ insert: [] })
    group.get('insert').flow = false
    doc.contents.items.unshift(group)
  }
  group.get('insert').items.push(...nodes)
}

function dropEmptyInserts(doc) {
  doc.contents.items = doc.contents.items.filter((item) => {
    const inserted = isMap(item) ? item.get('insert') : undefined
    return !(isSeq(inserted) && inserted.items.length === 0)
  })
}

/**
 * Three-way merge of the shared rows of two patch files.
 *
 * The side that changed since the last sync wins, and the source wins when both
 * did. A target that lost every shared row was reset rather than edited, so it
 * is refilled instead of emptying the source.
 */
export function mergePatches({ sourceText, targetText, base = {}, isShared, oneWay = [] }) {
  const source = parsePatch(sourceText, 'source patch')
  const target = parsePatch(targetText, 'target patch')
  const from = collect(source, isShared)
  const to = collect(target, isShared)
  const targetReset = to.size === 0
  const next = {}
  let sourceChanged = false
  let targetChanged = false
  for (const key of new Set([...from.keys(), ...to.keys()])) {
    const a = digest(from.get(key))
    const b = digest(to.get(key))
    const pinned = oneWay.includes(key.slice(key.indexOf(':') + 1))
    let kept = a
    if (a !== b) {
      if (targetReset || pinned || a !== (base[key] ?? null)) {
        removeRows(to.get(key))
        if (from.has(key)) copyRows(target, key, from.get(key))
        targetChanged = true
      } else {
        removeRows(from.get(key))
        if (to.has(key)) copyRows(source, key, to.get(key))
        sourceChanged = true
        kept = b
      }
    }
    if (kept !== null) next[key] = kept
  }
  if (sourceChanged) dropEmptyInserts(source)
  if (targetChanged) dropEmptyInserts(target)
  return {
    sourceText: sourceChanged ? String(source) : undefined,
    targetText: targetChanged ? String(target) : undefined,
    base: next,
  }
}

/** Row ids a bundle inserts, so settings for a shared plugin follow the plugin. */
async function bundleRowIds(dir) {
  const manifest = JSON.parse(await readFile(join(dir, MANIFEST), 'utf8'))
  const patches = [manifest.dsh?.bundle?.patch ?? []].flat()
  const ids = []
  for (const patch of patches) {
    const doc = parsePatch(await readFile(join(dir, patch), 'utf8'), join(dir, patch))
    for (const item of doc.contents.items) {
      const inserted = isMap(item) ? item.get('insert') : undefined
      if (isSeq(inserted)) for (const row of inserted.items) if (isMap(row)) ids.push(row.get('id'))
    }
  }
  return ids
}

async function linkPackage(link, destination) {
  const stat = await lstat(link).catch(() => undefined)
  if (stat !== undefined && !stat.isSymbolicLink()) throw new Error(`${link} is a real package, not a link; remove it from the target profile first`)
  const to = relative(await realpath(dirname(link)), destination)
  if (stat !== undefined) {
    if (await readlink(link) === to) return
    await rm(link)
  }
  await symlink(to, link)
}

/** Mirror which shared bundles are installed and enabled, linking to the source copies. */
async function syncBundles(source, target, bundles) {
  const from = JSON.parse(await readFile(join(source, MANIFEST), 'utf8'))
  const before = await readFile(join(target, MANIFEST), 'utf8')
  const to = JSON.parse(before)
  to.dependencies ??= {}
  const enabled = new Set(from.dsh.profile.bundles)
  const selected = to.dsh.profile.bundles.filter((name) => !bundles.includes(name))
  const shared = []
  for (const name of bundles) {
    const link = join(target, 'node_modules', name)
    if (Object.hasOwn(from.dependencies ?? {}, name)) {
      const installed = join(source, 'node_modules', name)
      await mkdir(dirname(link), { recursive: true })
      await linkPackage(link, installed)
      to.dependencies[name] = `link:${installed}`
    } else if (to.dependencies[name]?.startsWith(`link:${source}`)) {
      delete to.dependencies[name]
      await rm(link, { force: true })
    }
    if (enabled.has(name)) shared.push(name)
  }
  // Shared bundles load before target-only ones, as if they had been installed first.
  const builtIn = selected.filter((name) => ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'].includes(name))
  to.dsh.profile.bundles = [...builtIn, ...shared, ...selected.filter((name) => !builtIn.includes(name))]
  const after = `${JSON.stringify(to, null, 2)}\n`
  if (after !== before) await writeFileAtomic(join(target, MANIFEST), after, { mode: 0o644 })
  return after !== before
}

/** Run one sync pass between two profile directories. */
export async function syncProfiles({ source, target, statePath, bundles, rows, oneWay }) {
  if (await readOptional(join(target, MANIFEST)) === undefined) return { skipped: true }
  // DSH takes this same lock for its own profile writes.
  return withFileLock(join(source, MANIFEST), () => withFileLock(join(target, MANIFEST), async () => {
    const ids = new Set(rows)
    for (const name of bundles) {
      const dir = join(source, 'node_modules', name)
      if (await readOptional(join(dir, MANIFEST)) !== undefined) for (const id of await bundleRowIds(dir)) ids.add(id)
    }
    const isShared = (id, name) => typeof id === 'string' && (ids.has(id) || name === MCP_CLIENT)
    const state = JSON.parse(await readOptional(statePath) ?? '{}')
    const sourceText = await readFile(join(source, PATCH), 'utf8')
    const merged = mergePatches({ sourceText, targetText: await readOptional(join(target, PATCH)), base: state.rows, isShared, oneWay })
    const bundlesChanged = await syncBundles(source, target, bundles)
    if (merged.targetText !== undefined) await writeFileAtomic(join(target, PATCH), merged.targetText, { mode: 0o600 })
    if (merged.sourceText !== undefined) await writeFileAtomic(join(source, PATCH), merged.sourceText, { mode: 0o600 })
    await writeFileAtomic(statePath, `${JSON.stringify({ rows: merged.base }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
    return { bundlesChanged, toTarget: merged.targetText !== undefined, toSource: merged.sourceText !== undefined }
  }, { waitMs: 120_000 }), { waitMs: 120_000 })
}
