import test from 'node:test'
import assert from 'node:assert/strict'

import { buildOverview, fromContext } from '../lib/catalog.js'
import { createService, normalizeConfig } from '../lib/service.js'
import { buildState } from '../lib/state.js'
import { workspacePath, workspaceStatus } from '../lib/workspace-compat.js'
import {
  canReconcileMove,
  findWorkspaceByPath,
  reconcileMove,
  rollbackMoveReconcile,
} from '../lib/workspace-sync.js'

const config = normalizeConfig({})

// ---------------------------------------------------------------------------
// 0.3-shaped fixtures: Workspace carries `path` and `status()` directly.
// ---------------------------------------------------------------------------

function legacyWorkspace(id, path, sessionIds = []) {
  return {
    id,
    title: id.toUpperCase(),
    path,
    sessionIds: [...sessionIds],
    status: async () => 'ok',
    attachSession: async () => {},
    detachSession: async () => {},
  }
}

function legacyRegistry(workspaces) {
  const entities = new Map(workspaces.map((workspace) => [workspace.id, workspace]))
  return {
    headers: new Map(),
    sessionPaths: new Map(),
    invalidSessionPaths: new Map(),
    missingSessionPaths: new Set(),
    host: { rememberSessionPath() {} },
    get: (id) => entities.get(id),
    list: () => [...entities.values()],
    archivedSessionIds: [],
    pinnedSessionIds: [],
  }
}

// ---------------------------------------------------------------------------
// 0.4-shaped fixtures: Workspace has `defaultEnvironmentId` and no `path` /
// `status`; the registry's `environments` store owns both answers.
// ---------------------------------------------------------------------------

function environmentsStore(environments, unavailableIds = []) {
  const byId = new Map(environments.map((environment) => [environment.id, environment]))
  return {
    get: (id) => byId.get(id),
    require: (id) => {
      const environment = byId.get(id)
      if (environment === undefined) throw new Error(`ENVIRONMENT_UNKNOWN: ${id}`)
      return environment
    },
    mainDirectory: (id) => {
      const environment = byId.get(id)
      if (environment === undefined) throw new Error(`ENVIRONMENT_UNKNOWN: ${id}`)
      return environment.resources[0].path
    },
    unavailable: async (resources) => resources.filter((resource) => unavailableIds.includes(resource.path)),
  }
}

function modernWorkspace(id, title, environmentId, sessionIds = []) {
  const workspace = {
    id,
    title,
    defaultEnvironmentId: environmentId,
    sessionIds: [...sessionIds],
    async attachSession(sessionId) {
      if (!workspace.sessionIds.includes(sessionId)) workspace.sessionIds = [sessionId, ...workspace.sessionIds]
    },
    async detachSession(sessionId) {
      workspace.sessionIds = workspace.sessionIds.filter((candidate) => candidate !== sessionId)
    },
  }
  return workspace
}

function modernRegistry(workspaces, environments, unavailablePaths = []) {
  const entities = new Map(workspaces.map((workspace) => [workspace.id, workspace]))
  return {
    headers: new Map(),
    environments: environmentsStore(environments, unavailablePaths),
    get: (id) => entities.get(id),
    list: () => [...entities.values()],
    archivedSessionIds: [],
    pinnedSessionIds: [],
  }
}

function environment(id, path) {
  return {
    id,
    resources: [{ kind: 'dir', path }],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

test('0.3 host: path and status come from the legacy entity fields', async () => {
  const workspace = legacyWorkspace('w', '/legacy/work')
  const registry = legacyRegistry([workspace])
  assert.equal(workspacePath(registry, workspace), '/legacy/work')
  assert.equal(await workspaceStatus(registry, workspace), 'ok')

  workspace.status = async () => 'missing-dir'
  assert.equal(await workspaceStatus(registry, workspace), 'missing-dir')
  workspace.status = async () => {
    throw new Error('stat exploded')
  }
  assert.equal(await workspaceStatus(registry, workspace), 'missing-dir')
})

test('0.4 host: path comes from environments.mainDirectory and status from unavailable()', async () => {
  const workspace = modernWorkspace('w', 'W', 'env-w')
  const registry = modernRegistry([workspace], [environment('env-w', '/modern/work')])
  assert.equal('path' in workspace, false)
  assert.equal('status' in workspace, false)
  assert.equal(workspacePath(registry, workspace), '/modern/work')
  assert.equal(await workspaceStatus(registry, workspace), 'ok')

  const missing = modernRegistry([workspace], [environment('env-w', '/modern/work')], ['/modern/work'])
  assert.equal(await workspaceStatus(missing, workspace), 'missing-dir')

  const unknownEnv = modernRegistry([workspace], [])
  assert.equal(workspacePath(unknownEnv, workspace), undefined)
  assert.equal(await workspaceStatus(unknownEnv, workspace), 'missing-dir')

  const withoutCheck = modernRegistry([workspace], [environment('env-w', '/modern/work')])
  delete withoutCheck.environments.unavailable
  assert.equal(await workspaceStatus(withoutCheck, workspace), 'unknown')
})

test('catalog and buildState agree on paths and statuses under the 0.4 registry shape', async () => {
  const wsA = modernWorkspace('a', 'A', 'env-a', ['s1'])
  const wsB = modernWorkspace('b', 'B', 'env-b', ['s2'])
  const registry = modernRegistry(
    [wsA, wsB],
    [environment('env-a', '/modern/a'), environment('env-b', '/modern/b')],
    ['/modern/b'],
  )
  const headers = new Map([
    ['s1', { id: 's1', createdAt: 10, cwd: '/modern/a', isSeeded: false, delegationDepth: 0 }],
    ['s2', { id: 's2', createdAt: 20, cwd: '/modern/b', isSeeded: false, delegationDepth: 0 }],
  ])
  const snapshots = [
    { header: headers.get('s1'), sizeBytes: 1, formatStatus: 'current' },
    { header: headers.get('s2'), sizeBytes: 1, formatStatus: 'current' },
  ]
  const ctx = {
    sessions: { get: () => undefined, list: () => [] },
    llm: {},
    sessionPersistence: {
      list: async () => snapshots,
      locate: () => ({ kind: 'jsonl', path: '/tmp/session.v4.jsonl.zstd' }),
      stat: async () => undefined,
    },
    sessionQuery: { listSessions: async () => [], readTitleSnapshots: async () => [] },
    workspaceRegistry: registry,
    get(name) {
      if (name === 'workspaceRegistry') return registry
      if (name === 'sessionController') {
        return {
          list: async () => ({
            items: [...headers.values()].map((header) => ({
              sessionId: header.id,
              updatedAt: header.createdAt,
              running: false,
              blank: false,
              cwd: header.cwd,
            })),
          }),
        }
      }
      if (name === 'sessionProjectionCache') {
        return { cachedSnapshot: () => ({ asOfSeq: 1, values: { title: '', sessionListMetadata: { blank: false } } }), cachedPredecessorTitle: () => undefined }
      }
      if (name === 'sessionProjections') return { cachedSnapshot: () => undefined }
      return undefined
    },
  }
  const state = await buildState(ctx, config)
  assert.deepEqual(
    state.workspaces.map((workspace) => ({ id: workspace.id, path: workspace.path, status: workspace.status })),
    [
      { id: 'a', path: '/modern/a', status: 'ok' },
      { id: 'b', path: '/modern/b', status: 'missing-dir' },
    ],
  )
  // cwd-based membership mapping must use the resolved main directory.
  assert.equal(state.sessions.find((row) => row.id === 's1').workspaceId, 'a')
  assert.equal(state.sessions.find((row) => row.id === 's1').membership, 'ledger')
  assert.equal(state.sessions.find((row) => row.id === 's2').workspaceId, 'b')

  const catalog = await fromContext(ctx, config, {})
  assert.deepEqual(
    catalog.workspaces.map((workspace) => ({ id: workspace.id, path: workspace.path, status: workspace.status })),
    [
      { id: 'a', path: '/modern/a', status: 'ok' },
      { id: 'b', path: '/modern/b', status: 'missing-dir' },
    ],
  )
  assert.equal(catalog.workspaceById.get('a').path, '/modern/a')
  const overview = buildOverview(catalog)
  assert.deepEqual(
    overview.workspaces.map((workspace) => ({ id: workspace.id, path: workspace.path, status: workspace.status })),
    [
      { id: 'a', path: '/modern/a', status: 'ok' },
      { id: 'b', path: '/modern/b', status: 'missing-dir' },
    ],
  )
})

/** Minimal host whose only workspace source is a 0.4-shaped registry. */
function repairCtx(registry) {
  return {
    sessions: { get: () => undefined, list: () => [] },
    llm: {},
    sessionPersistence: { locate: () => ({ kind: 'jsonl', path: '/tmp/x' }), stat: async () => undefined },
    workspaceRegistry: registry,
    get(name) {
      if (name === 'workspaceRegistry') return registry
      if (name === 'sessionProjectionCache') {
        return { cachedSnapshot: () => ({ asOfSeq: 1, values: {} }), cachedPredecessorTitle: () => undefined }
      }
      if (name === 'sessionProjections') return { cachedSnapshot: () => undefined }
      return undefined
    },
  }
}

test('repair refuses a workspace whose environment directory is unavailable (0.4)', async () => {
  const workspace = modernWorkspace('w1', 'A', 'env-w1')
  const registry = modernRegistry([workspace], [environment('env-w1', '/work/a')], ['/work/a'])
  registry.headers.set('s1', { id: 's1', createdAt: 10, cwd: '/work/a', isSeeded: false, delegationDepth: 0 })
  const service = createService(repairCtx(registry), config)
  const result = await service.repair(['s1'])
  assert.equal(result.results[0].error.code, 'workspace-missing')
  assert.equal(result.results[0].error.details.path, '/work/a')
})

test('repair attaches a cwd-only session when the 0.4 environment directory is available', async () => {
  let attached = []
  const workspace = modernWorkspace('w1', 'A', 'env-w1')
  workspace.attachSession = async (id) => {
    attached.push(id)
    workspace.sessionIds = [id, ...workspace.sessionIds]
  }
  const registry = modernRegistry([workspace], [environment('env-w1', '/work/a')])
  registry.headers.set('s1', { id: 's1', createdAt: 10, cwd: '/work/a', isSeeded: false, delegationDepth: 0 })
  const service = createService(repairCtx(registry), config)
  const result = await service.repair(['s1'])
  assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
  assert.deepEqual(attached, ['s1'])
})

test('workspace-sync: path lookup and move reconciliation work on 0.4 and 0.3 registries', async () => {
  // 0.3
  const legacy = legacyWorkspace('w-legacy', '/legacy/work')
  const legacyReg = legacyRegistry([legacy])
  assert.equal(canReconcileMove(legacyReg), true)
  assert.equal(findWorkspaceByPath(legacyReg, '/legacy/work'), legacy)

  // 0.4
  const modern = modernWorkspace('w-modern', 'W', 'env-modern', ['s-old'])
  const modernReg = modernRegistry([modern], [environment('env-modern', '/modern/work')])
  assert.equal(canReconcileMove(modernReg), true)
  assert.equal(findWorkspaceByPath(modernReg, '/modern/work'), modern)
  assert.equal(findWorkspaceByPath(modernReg, '/modern/other'), undefined)

  const calls = []
  const source = {
    id: 'w-source',
    attachSession: async () => {},
    detachSession: async (id) => calls.push(['detach', id]),
  }
  modernReg.headers.set('s-old', { id: 's-old', cwd: '/source' })
  await reconcileMove({
    registry: modernReg,
    id: 's-old',
    oldHeader: { id: 's-old', cwd: '/source' },
    newHeader: { id: 's-old', cwd: '/target' },
    source,
    target: modern,
  })
  assert.equal(modernReg.headers.get('s-old').cwd, '/target')
  assert.deepEqual(modern.sessionIds, ['s-old'])
  assert.deepEqual(calls, [['detach', 's-old']])

  await rollbackMoveReconcile({
    registry: modernReg,
    id: 's-old',
    oldHeader: { id: 's-old', cwd: '/source' },
    source,
    target: modern,
    sourcePath: '/source',
  })
  assert.equal(modernReg.headers.get('s-old').cwd, '/source')
  assert.deepEqual(modern.sessionIds, [])
  assert.equal(calls.at(-1)[0], 'detach')

  // A registry with neither host seam cannot reconcile a move.
  assert.equal(canReconcileMove({ get() {}, list: () => [], headers: new Map() }), false)
})
