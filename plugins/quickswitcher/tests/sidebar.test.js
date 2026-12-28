import { test } from 'node:test'
import assert from 'node:assert/strict'
import { revealStep } from '../src/client/sidebar.ts'

const workspaces = {
  items: [
    { workspaceId: 'root', path: '/work', sessionIds: [] },
    { workspaceId: 'repo', path: '/work/repo', sessionIds: ['chat'] },
    { workspaceId: 'unrelated', path: '/work/re', sessionIds: [] },
  ],
  archivedSessionIds: [],
}

function sidebar() {
  const rows = new Map()
  const actions = []
  const add = (key, expanded) => rows.set(key, {
    getAttribute: name => name === 'aria-expanded' ? expanded : null,
    click: () => actions.push(['click', key]),
    scrollIntoView: options => actions.push(['scroll', key, options]),
  })
  return { add, find: key => rows.get(key), actions }
}

const nearest = { block: 'nearest', inline: 'nearest', behavior: 'instant' }

test('reveals a chat after the workspace ancestors and overflow render it', () => {
  const { add, find, actions } = sidebar()
  const target = { kind: 'session', id: 'chat' }
  add('workspace:root', 'false')
  add('workspace:unrelated', 'false')
  assert.equal(revealStep(find, target, workspaces), 'retry')
  add('workspace:root', 'true')
  add('workspace:repo', 'false')
  assert.equal(revealStep(find, target, workspaces), 'retry')
  add('workspace:repo', 'true')
  add('overflow:repo', 'false')
  assert.equal(revealStep(find, target, workspaces), 'retry')
  add('session:chat')
  assert.equal(revealStep(find, target, workspaces), 'done')
  assert.deepEqual(actions, [
    ['click', 'workspace:root'],
    ['click', 'workspace:repo'],
    ['click', 'overflow:repo'],
    ['scroll', 'session:chat', nearest],
  ])
})

test('reveals the workspace header without unfolding it, or its new session in flat view', () => {
  const target = { kind: 'workspace', id: 'repo', sessionId: 'draft' }
  const grouped = sidebar()
  grouped.add('workspace:repo', 'false')
  grouped.add('session:draft')
  assert.equal(revealStep(grouped.find, target, workspaces), 'done')
  assert.deepEqual(grouped.actions, [['scroll', 'workspace:repo', nearest]])

  const flat = sidebar()
  flat.add('session:draft')
  assert.equal(revealStep(flat.find, target, workspaces), 'done')
  assert.deepEqual(flat.actions, [['scroll', 'session:draft', nearest]])
  assert.equal(revealStep(flat.find, { kind: 'session', id: 'missing' }, workspaces), 'done')
  assert.equal(flat.actions.length, 1)
})
