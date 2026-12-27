import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { mkdtemp, mkdir, readFile, readdir, appendFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { createService, normalizeConfig } from '../lib/service.js'
import { currentLogFile, dirSize } from '../lib/store-jsonl.js'

const CHECKSUM = zlib.constants?.ZSTD_c_checksumFlag
const HAS_ZSTD = typeof zlib.zstdCompressSync === 'function'

function frame(text) {
  return zlib.zstdCompressSync(Buffer.from(text), { params: { [CHECKSUM]: 1 } })
}

function projectKey(cwd) {
  let readable = ''
  let separatorRun = false
  for (let index = 0; index < cwd.length; index += 1) {
    const ch = cwd[index]
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/u.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${cwd.charCodeAt(index).toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/u, '') || 'root').slice(0, 251)}--`
}

function encodeSegment(value) {
  let out = ''
  for (let index = 0; index < value.length; index += 1) {
    const ch = value[index]
    if (ch !== '~' && /^[A-Za-z0-9._-]$/u.test(ch)) out += ch
    else out += `~${value.charCodeAt(index).toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}

function decodeZstdFrames(buf) {
  const MAGIC = 0xfd2fb528
  const offsets = []
  for (let at = 0; at + 4 <= buf.length; ) {
    const hit = buf.indexOf(0x28, at)
    if (hit === -1) break
    if (buf.readUInt32LE(hit) === MAGIC) offsets.push(hit)
    at = hit + 1
  }
  if (offsets.length === 0 || offsets[0] !== 0) throw new Error('not a zstd frame stream')
  const ends = [...offsets.slice(1), buf.length]
  let text = ''
  for (let index = 0; index < offsets.length; index += 1) {
    text += zlib.zstdDecompressSync(buf.subarray(offsets[index], ends[index])).toString('utf8')
  }
  return text
}

async function readLog(file) {
  const buf = await readFile(file)
  const text = file.endsWith('.zstd') ? decodeZstdFrames(buf) : buf.toString('utf8')
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line))
}

async function readHeaderOf(dir) {
  const log = await currentLogFile(dir)
  if (log === undefined) return undefined
  const lines = await readLog(log.path)
  return lines[0]?.type === 'session' ? lines[0] : undefined
}

async function scanDirs(root) {
  const found = []
  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch {
    return found
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const sessions = await readdir(join(root, project.name), { withFileTypes: true }).catch(() => [])
    for (const session of sessions) {
      if (!session.isDirectory()) continue
      found.push(join(root, project.name, session.name))
    }
  }
  return found
}

function makePersistence(root) {
  return {
    locate({ id, cwd }) {
      return { kind: 'jsonl', path: join(root, projectKey(cwd), encodeSegment(id), 'session.v4.jsonl.zstd') }
    },
    async stat(id) {
      const dirs = await scanDirs(root)
      for (const dir of dirs) {
        const header = await readHeaderOf(dir)
        if (header?.id === id) return { header, sizeBytes: await dirSize(dir) }
      }
      return undefined
    },
    async list() {
      const out = []
      for (const dir of await scanDirs(root)) {
        const header = await readHeaderOf(dir)
        if (header !== undefined) out.push({ header, sizeBytes: await dirSize(dir) })
      }
      return out
    },
    async open(id) {
      const dirs = await scanDirs(root)
      let dir
      for (const candidate of dirs) {
        const header = await readHeaderOf(candidate)
        if (header?.id === id) dir = candidate
      }
      if (dir === undefined) throw new Error(`not found: ${id}`)
      const log = await currentLogFile(dir)
      const events = (await readLog(log.path)).filter((line) => line.type !== 'session')
      return {
        async read() {
          return { events }
        },
        async append(batch) {
          for (const event of batch) await appendFile(log.path, frame(`${JSON.stringify(event)}\n`))
        },
        async flush() {},
        async close() {},
      }
    },
  }
}

function makeQuery(persistence, root) {
  return {
    async readSession(id) {
      const snapshot = await persistence.stat(id)
      if (snapshot === undefined) throw new Error(`not found: ${id}`)
      const dirs = await scanDirs(root)
      for (const dir of dirs) {
        const header = await readHeaderOf(dir)
        if (header?.id !== id) continue
        const log = await currentLogFile(dir)
        const events = (await readLog(log.path)).filter((line) => line.type !== 'session')
        return { session: header, events }
      }
      throw new Error(`not found: ${id}`)
    },
    async readSurface(id) {
      const session = await this.readSession(id)
      return { events: session.events }
    },
    async readTitleSnapshots(ids) {
      const out = []
      for (const id of ids) {
        try {
          const session = await this.readSession(id)
          const title = [...session.events].reverse().find((event) => event.type === 'session/title')
          out.push({
            sessionId: id,
            status: 'fulfilled',
            value: { title: { title: title?.data?.title ?? '' } },
          })
        } catch (error) {
          out.push({ sessionId: id, status: 'rejected', reason: error })
        }
      }
      return out
    },
    async traceSession() {
      return { descendants: [] }
    },
    async listSessions() {
      return []
    },
  }
}

function makeWorkspace(id, path, sessionIds) {
  const workspace = {
    id,
    title: id,
    path,
    sessionIds: [...sessionIds],
    async status() {
      return 'ok'
    },
    async attachSession(sessionId) {
      if (!workspace.sessionIds.includes(sessionId)) workspace.sessionIds = [sessionId, ...workspace.sessionIds]
    },
    async detachSession(sessionId) {
      workspace.sessionIds = workspace.sessionIds.filter((candidate) => candidate !== sessionId)
    },
  }
  return workspace
}

function makeRegistry(workspaces, archived = [], options = {}) {
  let archivedIds = [...archived]
  const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]))
  const registry = {
    headers: new Map(),
    sessionPaths: new Map(),
    invalidSessionPaths: new Map(),
    missingSessionPaths: new Set(),
    host: {
      rememberSessionPath(sessionId, path) {
        if (options.throwOnRemember === true) throw new Error('cache seam changed')
        registry.sessionPaths.set(sessionId, path)
      },
    },
    get: (id) => byId.get(id),
    list: () => workspaces,
    async archiveSession(sessionId) {
      if (!archivedIds.includes(sessionId)) archivedIds = [...archivedIds, sessionId]
    },
    async unarchiveSession(sessionId) {
      archivedIds = archivedIds.filter((id) => id !== sessionId)
    },
  }
  Object.defineProperty(registry, 'archivedSessionIds', { get: () => archivedIds })
  Object.defineProperty(registry, 'pinnedSessionIds', { get: () => [] })
  return registry
}

/**
 * Rewrap 0.3-shaped workspaces as the 0.4 host serves them: no `path` /
 * `status()` on the entity, a `defaultEnvironmentId` instead, and the
 * directory facts answered by `registry.environments`.
 *
 * 0.4 also enforces one-owner membership: `attachSession` rejects a session
 * another workspace still accounts with `WorkspaceSessionOwnedError`
 * (`WORKSPACE_SESSION_OWNED`), so a move on this shape only succeeds when the
 * source is detached first. That is the shape the real 0.4 host served when
 * moving between workspaces failed.
 */
function modernRegistryFor(workspaces, archived = [], options = {}) {
  let archivedIds = [...archived]
  const environments = []
  const byId = new Map()
  for (const legacy of workspaces) {
    const environmentId = `env-${legacy.id}`
    const environment = {
      id: environmentId,
      resources: [{ kind: 'dir', path: legacy.path }],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    environments.push(environment)
    const entity = {
      id: legacy.id,
      title: legacy.title,
      defaultEnvironmentId: environmentId,
      get sessionIds() {
        return legacy.sessionIds
      },
      async attachSession(sessionId) {
        if (legacy.sessionIds.includes(sessionId)) return
        for (const [ownerId, other] of byId) {
          if (ownerId !== entity.id && other.sessionIds.includes(sessionId)) {
            const error = new Error(
              `cannot attach session '${sessionId}': workspace '${ownerId}' already accounts it`,
            )
            error.name = 'WorkspaceSessionOwnedError'
            error.code = 'WORKSPACE_SESSION_OWNED'
            error.sessionId = sessionId
            error.ownerId = ownerId
            throw error
          }
        }
        legacy.sessionIds = [sessionId, ...legacy.sessionIds]
      },
      async detachSession(sessionId) {
        legacy.sessionIds = legacy.sessionIds.filter((candidate) => candidate !== sessionId)
      },
    }
    byId.set(entity.id, entity)
  }
  const unavailablePaths = options.unavailable ?? []
  const envById = new Map(environments.map((environment) => [environment.id, environment]))
  const registry = {
    headers: new Map(),
    environments: {
      get: (id) => envById.get(id),
      require: (id) => {
        const environment = envById.get(id)
        if (environment === undefined) throw new Error(`ENVIRONMENT_UNKNOWN: ${id}`)
        return environment
      },
      mainDirectory: (id) => {
        const environment = envById.get(id)
        if (environment === undefined) throw new Error(`ENVIRONMENT_UNKNOWN: ${id}`)
        return environment.resources[0].path
      },
      unavailable: async (resources) => resources.filter((resource) => unavailablePaths.includes(resource.path)),
    },
    get: (id) => byId.get(id),
    list: () => [...byId.values()],
    async archiveSession(sessionId) {
      if (!archivedIds.includes(sessionId)) archivedIds = [...archivedIds, sessionId]
    },
    async unarchiveSession(sessionId) {
      archivedIds = archivedIds.filter((id) => id !== sessionId)
    },
  }
  Object.defineProperty(registry, 'archivedSessionIds', { get: () => archivedIds })
  Object.defineProperty(registry, 'pinnedSessionIds', { get: () => [] })
  return { registry, byId }
}

async function makeFixture(options = {}) {
  if (!HAS_ZSTD) return undefined
  const base = await mkdtemp(join(tmpdir(), 'dsh-session-mng-svc-'))
  const root = join(base, 'sessions')
  const oldCwd = '/tmp/dsm-old'
  const newCwd = '/tmp/dsm-new'
  const id = 'session-move-1'
  const sourceDir = join(root, projectKey(oldCwd), id)
  await mkdir(sourceDir, { recursive: true })
  const header = { type: 'session', version: 4, id, createdAt: 1, cwd: oldCwd, isSeeded: false, agentPreset: 'standard' }
  const events = options.events ?? [
    { type: 'user/message', seq: 0, time: 1, data: { content: [{ type: 'text', text: 'hello' }] } },
    { type: 'assistant/message', seq: 1, time: 2, data: { message: { content: [] } } },
  ]
  const logPath = join(sourceDir, 'session.v4.jsonl.zstd')
  await writeFile(logPath, Buffer.concat([frame(`${JSON.stringify(header)}\n`), ...events.map((event) => frame(`${JSON.stringify(event)}\n`))]))
  await writeFile(join(sourceDir, 'extra.txt'), 'keep')
  const oldWorkspace = makeWorkspace('w-old', oldCwd, [id])
  const newWorkspace = makeWorkspace('w-new', newCwd, [])
  const persistence = makePersistence(root)
  const query = makeQuery(persistence, root)
  const registry = makeRegistry([oldWorkspace, newWorkspace])
  const ctx = {
    sessions: { get: () => undefined },
    sessionPersistence: persistence,
    sessionQuery: query,
    workspaceRegistry: registry,
    sessionTitle: { rename() { throw new Error('live only') } },
    llm: {},
    agents: { get: () => undefined },
    logger: { info() {}, warn() {} },
    get(name) {
      if (name === 'agents') return this.agents
      return this[name]
    },
  }
  Object.assign(ctx, options.services ?? {})
  return { base, root, oldCwd, newCwd, id, sourceDir, oldWorkspace, newWorkspace, registry, ctx }
}

test('move relocates a cold session and updates both workspaces', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.id], 'w-new')
    assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
    assert.deepEqual(fixture.oldWorkspace.sessionIds, [])
    assert.deepEqual(fixture.newWorkspace.sessionIds, [fixture.id])
    const movedDir = join(fixture.root, projectKey(fixture.newCwd), fixture.id)
    const log = await currentLogFile(movedDir)
    assert.ok(log)
    const header = (await readLog(log.path))[0]
    assert.equal(header.cwd, fixture.newCwd)
    assert.equal((await readLog(log.path)).filter((line) => line.type !== 'session').length, 2)
    assert.equal(await readFile(join(movedDir, 'extra.txt'), 'utf8'), 'keep')
    assert.equal(await currentLogFile(fixture.sourceDir), undefined)
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('move relocates a cold session on a 0.4-shaped registry (no entity path/status)', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const modern = modernRegistryFor([fixture.oldWorkspace, fixture.newWorkspace])
    const ctx = { ...fixture.ctx, workspaceRegistry: modern.registry }
    const service = createService(ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.id], 'w-new')
    assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
    assert.equal(result.results[0].cwd.to, fixture.newCwd)
    assert.deepEqual(fixture.oldWorkspace.sessionIds, [])
    assert.deepEqual(fixture.newWorkspace.sessionIds, [fixture.id])
    assert.equal(modern.registry.headers.get(fixture.id).cwd, fixture.newCwd)
    const movedDir = join(fixture.root, projectKey(fixture.newCwd), fixture.id)
    const log = await currentLogFile(movedDir)
    assert.ok(log)
    const header = (await readLog(log.path))[0]
    assert.equal(header.cwd, fixture.newCwd)
    assert.equal(await currentLogFile(fixture.sourceDir), undefined)
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('move refuses a 0.4 target whose environment directory is unavailable', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const modern = modernRegistryFor([fixture.oldWorkspace, fixture.newWorkspace], [], {
      unavailable: [fixture.newCwd],
    })
    const ctx = { ...fixture.ctx, workspaceRegistry: modern.registry }
    const service = createService(ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    await assert.rejects(
      service.move([fixture.id], 'w-new'),
      (error) =>
        error.code === 'workspace-missing' &&
        error.status === 409 &&
        error.details.path === fixture.newCwd,
    )
    assert.ok(await currentLogFile(fixture.sourceDir))
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('0.4 move detaches the source before attaching the target', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const calls = []
    const modern = modernRegistryFor([fixture.oldWorkspace, fixture.newWorkspace])
    for (const legacy of [fixture.oldWorkspace, fixture.newWorkspace]) {
      const entity = modern.byId.get(legacy.id)
      const attach = entity.attachSession
      const detach = entity.detachSession
      entity.attachSession = async (sessionId) => {
        calls.push(['attach', entity.id, sessionId])
        return attach.call(entity, sessionId)
      }
      entity.detachSession = async (sessionId) => {
        calls.push(['detach', entity.id, sessionId])
        return detach.call(entity, sessionId)
      }
    }
    const ctx = { ...fixture.ctx, workspaceRegistry: modern.registry }
    const service = createService(ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.id], 'w-new')
    assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
    assert.deepEqual(calls, [
      ['detach', 'w-old', fixture.id],
      ['attach', 'w-new', fixture.id],
    ])
    assert.deepEqual(fixture.oldWorkspace.sessionIds, [])
    assert.deepEqual(fixture.newWorkspace.sessionIds, [fixture.id])
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('0.4 negative: attaching a session another workspace still accounts is WORKSPACE_SESSION_OWNED', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const modern = modernRegistryFor([fixture.oldWorkspace, fixture.newWorkspace])
    const target = modern.byId.get('w-new')
    await assert.rejects(target.attachSession(fixture.id), (error) => {
      assert.equal(error.name, 'WorkspaceSessionOwnedError')
      assert.equal(error.code, 'WORKSPACE_SESSION_OWNED')
      assert.equal(error.ownerId, 'w-old')
      assert.match(error.message, /workspace 'w-old' already accounts it/)
      return true
    })
    assert.deepEqual(fixture.oldWorkspace.sessionIds, [fixture.id])
    assert.deepEqual(fixture.newWorkspace.sessionIds, [])
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('0.4 move restores the source accounting when the target attach is refused', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const modern = modernRegistryFor([fixture.oldWorkspace, fixture.newWorkspace])
    const calls = []
    const target = modern.byId.get('w-new')
    target.attachSession = async (sessionId) => {
      calls.push(['attach', sessionId])
      const error = new Error(`cannot attach session '${sessionId}': workspace 'w-old' already accounts it`)
      error.name = 'WorkspaceSessionOwnedError'
      error.code = 'WORKSPACE_SESSION_OWNED'
      throw error
    }
    const source = modern.byId.get('w-old')
    const detach = source.detachSession
    source.detachSession = async (sessionId) => {
      calls.push(['detach', sessionId])
      return detach.call(source, sessionId)
    }
    const ctx = { ...fixture.ctx, workspaceRegistry: modern.registry }
    const service = createService(ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.id], 'w-new')
    assert.equal(result.totals.failed, 1)
    assert.equal(result.results[0].error.code, 'WORKSPACE_SESSION_OWNED')
    assert.deepEqual(calls, [
      ['detach', fixture.id],
      ['attach', fixture.id],
    ])
    // The refused attach must not strand the session ungrouped.
    assert.deepEqual(fixture.oldWorkspace.sessionIds, [fixture.id])
    assert.deepEqual(fixture.newWorkspace.sessionIds, [])
    assert.ok(await currentLogFile(fixture.sourceDir), 'bytes rolled back to the source directory')
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('0.3 move keeps the attach-then-detach order', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const calls = []
    for (const legacy of [fixture.oldWorkspace, fixture.newWorkspace]) {
      const attach = legacy.attachSession
      const detach = legacy.detachSession
      legacy.attachSession = async (sessionId) => {
        calls.push(['attach', legacy.id, sessionId])
        return attach.call(legacy, sessionId)
      }
      legacy.detachSession = async (sessionId) => {
        calls.push(['detach', legacy.id, sessionId])
        return detach.call(legacy, sessionId)
      }
    }
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.id], 'w-new')
    assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
    assert.deepEqual(calls, [
      ['attach', 'w-new', fixture.id],
      ['detach', 'w-old', fixture.id],
    ])
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('move rolls back when the registry cache seam fails', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const registry = makeRegistry([fixture.oldWorkspace, fixture.newWorkspace], [], { throwOnRemember: true })
    const ctx = { ...fixture.ctx, workspaceRegistry: registry }
    const service = createService(ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.id], 'w-new')
    assert.equal(result.totals.failed, 1)
    assert.equal(await currentLogFile(fixture.sourceDir).then((value) => value?.name), 'session.v4.jsonl.zstd')
    assert.equal(await currentLogFile(join(fixture.root, projectKey(fixture.newCwd), fixture.id)), undefined)
    const header = (await readLog(join(fixture.sourceDir, 'session.v4.jsonl.zstd')))[0]
    assert.equal(header.cwd, fixture.oldCwd)
    assert.deepEqual(fixture.oldWorkspace.sessionIds, [fixture.id])
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('permanent delete removes an archived session and its accounting', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const registry = makeRegistry([fixture.oldWorkspace, fixture.newWorkspace], [fixture.id])
    const ctx = { ...fixture.ctx, workspaceRegistry: registry }
    const service = createService(ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.remove([fixture.id], true)
    assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
    assert.equal(result.results[0].deleted, 1)
    assert.equal(await currentLogFile(fixture.sourceDir), undefined)
    assert.deepEqual(registry.archivedSessionIds, [])
    assert.deepEqual(fixture.oldWorkspace.sessionIds, [])
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('delete refuses an unarchived session', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.remove([fixture.id], true)
    assert.equal(result.totals.failed, 1)
    assert.equal(result.results[0].error.code, 'archived-required')
    assert.ok(await currentLogFile(fixture.sourceDir))
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

/**
 * Root session with an ordinary (historical) fork child and, unless disabled, a
 * delegation subagent child. `traceSession` mirrors the host: every child that
 * records `parentSession` is reported as a descendant, forks included.
 */
async function makeLineageFixture(options = {}) {
  if (!HAS_ZSTD) return undefined
  const base = await mkdtemp(join(tmpdir(), 'dsh-session-mng-lineage-'))
  const root = join(base, 'sessions')
  const cwd = '/tmp/dsm-lineage'
  const newCwd = '/tmp/dsm-lineage-new'
  const rootId = 'session-lineage-root'
  const forkId = 'session-lineage-fork'
  const subId = 'subagent-lineage-child'
  const write = async (header, events = []) => {
    const dir = join(root, projectKey(cwd), header.id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat([
      frame(`${JSON.stringify(header)}\n`),
      ...events.map((event) => frame(`${JSON.stringify(event)}\n`)),
    ]))
    return dir
  }
  const rootHeader = { type: 'session', version: 4, id: rootId, createdAt: 1, cwd, isSeeded: false, delegationDepth: 0 }
  const forkHeader = {
    type: 'session', version: 4, id: forkId, createdAt: 2, cwd,
    parentSession: rootId, isSeeded: true, delegationDepth: 0,
  }
  const subHeader = {
    type: 'session', version: 4, id: subId, createdAt: 3, cwd,
    parentSession: rootId, origin: 'subagent', delegationDepth: 1,
  }
  const rootDir = await write(rootHeader, [
    { type: 'user/message', seq: 0, time: 1, data: { content: [{ type: 'text', text: 'root' }] } },
  ])
  const forkDir = await write(forkHeader, [
    { type: 'user/message', seq: 0, time: 1, data: { content: [{ type: 'text', text: 'fork' }] } },
  ])
  const withSubagent = options.withSubagent !== false
  const subDir = withSubagent ? await write(subHeader, []) : undefined
  const workspace = makeWorkspace('w', cwd, [rootId, forkId, ...(withSubagent ? [subId] : [])])
  const newWorkspace = makeWorkspace('w-new', newCwd, [])
  const persistence = makePersistence(root)
  const query = makeQuery(persistence, root)
  query.traceSession = async (id) => ({
    descendants: id === rootId
      ? [
          { session: { header: forkHeader, events: [] }, descendants: [] },
          ...(withSubagent ? [{ session: { header: subHeader, events: [] }, descendants: [] }] : []),
        ]
      : [],
  })
  const registry = makeRegistry([workspace, newWorkspace], [rootId])
  const ctx = {
    sessions: { get: () => undefined },
    sessionPersistence: persistence,
    sessionQuery: query,
    workspaceRegistry: registry,
    sessionTitle: { rename() { throw new Error('live only') } },
    llm: {},
    agents: { get: () => undefined },
    logger: { info() {}, warn() {} },
    get(name) {
      if (name === 'agents') return this.agents
      return this[name]
    },
  }
  return { base, root, cwd, newCwd, rootId, forkId, subId, rootDir, forkDir, subDir, workspace, newWorkspace, registry, ctx }
}

test('delete cascades subagents but keeps an ordinary fork', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeLineageFixture()
  try {
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const preview = await service.deletePreview([fixture.rootId])
    assert.equal(preview.descendantCount, 1)
    assert.deepEqual(preview.sessions.map((row) => row.id), [fixture.rootId, fixture.subId])
    assert.deepEqual(preview.forkChildren.map((row) => row.id), [fixture.forkId])
    assert.equal(preview.forkChildren[0].parentId, fixture.rootId)

    const result = await service.remove([fixture.rootId], true)
    assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
    assert.equal(result.results[0].deleted, 2)
    assert.equal(await currentLogFile(fixture.rootDir), undefined)
    assert.equal(await currentLogFile(fixture.subDir), undefined)
    assert.ok(await currentLogFile(fixture.forkDir), 'the ordinary fork log must survive its source')
    assert.deepEqual(fixture.registry.archivedSessionIds, [])
    assert.deepEqual(fixture.workspace.sessionIds, [fixture.forkId])
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('an ordinary fork descendant no longer blocks moving its source', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeLineageFixture({ withSubagent: false })
  try {
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.rootId], 'w-new')
    assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
    assert.deepEqual(fixture.workspace.sessionIds, [fixture.forkId])
    assert.deepEqual(fixture.newWorkspace.sessionIds, [fixture.rootId])
    assert.ok(await currentLogFile(fixture.forkDir), 'the fork stays where it was')
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('a root moves together with its subagent descendants', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeLineageFixture()
  try {
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.rootId], 'w-new')
    assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
    const moved = result.results[0]
    assert.equal(moved.family, 2, 'the family is the root plus one subagent')
    assert.deepEqual([...moved.sessions].sort(), [fixture.rootId, fixture.subId].sort())
    assert.deepEqual(fixture.workspace.sessionIds, [fixture.forkId], 'only the ordinary fork stays behind')
    assert.deepEqual([...fixture.newWorkspace.sessionIds].sort(), [fixture.rootId, fixture.subId].sort())
    assert.equal(await currentLogFile(fixture.rootDir), undefined, 'the root left its old directory')
    assert.equal(await currentLogFile(fixture.subDir), undefined, 'the subagent followed its root')
    assert.ok(await currentLogFile(fixture.forkDir), 'the fork keeps its own directory')

    const movedRoot = await readHeaderOf(join(fixture.root, projectKey(fixture.newCwd), encodeSegment(fixture.rootId)))
    const movedSub = await readHeaderOf(join(fixture.root, projectKey(fixture.newCwd), encodeSegment(fixture.subId)))
    assert.equal(movedRoot?.cwd, fixture.newCwd)
    assert.equal(movedSub?.cwd, fixture.newCwd)
    assert.equal(movedSub?.parentSession, fixture.rootId, 'lineage survives the move')
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('a live subagent refuses the whole family before any byte moves', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeLineageFixture()
  try {
    fixture.ctx.sessions = { get: (id) => (id === fixture.subId ? { id } : undefined) }
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.rootId], 'w-new')
    assert.equal(result.totals.failed, 1)
    assert.equal(result.results[0].error.code, 'session-live')
    assert.equal(result.results[0].error.details?.sessionId, fixture.subId)
    assert.ok(await currentLogFile(fixture.rootDir), 'the root stays put when the family cannot move')
    assert.deepEqual(fixture.newWorkspace.sessionIds, [])
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('0.4: a root and its subagent descendants move as one family, detaching the source first', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeLineageFixture()
  try {
    const modern = modernRegistryFor([fixture.workspace, fixture.newWorkspace], [fixture.rootId])
    const calls = []
    for (const id of ['w', 'w-new']) {
      const entity = modern.byId.get(id)
      const attach = entity.attachSession
      const detach = entity.detachSession
      entity.attachSession = async (sessionId) => {
        calls.push(['attach', id, sessionId])
        return attach.call(entity, sessionId)
      }
      entity.detachSession = async (sessionId) => {
        calls.push(['detach', id, sessionId])
        return detach.call(entity, sessionId)
      }
    }
    const ctx = { ...fixture.ctx, workspaceRegistry: modern.registry }
    const service = createService(ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.rootId], 'w-new')
    assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
    assert.equal(result.results[0].family, 2)
    assert.deepEqual(fixture.workspace.sessionIds, [fixture.forkId], 'only the ordinary fork stays behind')
    assert.deepEqual([...fixture.newWorkspace.sessionIds].sort(), [fixture.rootId, fixture.subId].sort())
    for (const member of [fixture.rootId, fixture.subId]) {
      assert.deepEqual(
        calls.filter((call) => call[2] === member),
        [
          ['detach', 'w', member],
          ['attach', 'w-new', member],
        ],
        `member ${member} detaches before attaching`,
      )
    }
    assert.equal(calls.length, 4, 'the fork is never touched')
    const movedRoot = await readHeaderOf(join(fixture.root, projectKey(fixture.newCwd), encodeSegment(fixture.rootId)))
    const movedSub = await readHeaderOf(join(fixture.root, projectKey(fixture.newCwd), encodeSegment(fixture.subId)))
    assert.equal(movedRoot?.cwd, fixture.newCwd)
    assert.equal(movedSub?.cwd, fixture.newCwd)
    assert.equal(movedSub?.parentSession, fixture.rootId, 'lineage survives the move')
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('0.4: moving a session into its own workspace touches no ledger row', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const modern = modernRegistryFor([fixture.oldWorkspace, fixture.newWorkspace])
    const calls = []
    for (const id of ['w-old', 'w-new']) {
      const entity = modern.byId.get(id)
      const attach = entity.attachSession
      const detach = entity.detachSession
      entity.attachSession = async (sessionId) => {
        calls.push(['attach', id, sessionId])
        return attach.call(entity, sessionId)
      }
      entity.detachSession = async (sessionId) => {
        calls.push(['detach', id, sessionId])
        return detach.call(entity, sessionId)
      }
    }
    const ctx = { ...fixture.ctx, workspaceRegistry: modern.registry }
    const service = createService(ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.move([fixture.id], 'w-old')
    assert.equal(result.totals.succeeded, 1, JSON.stringify(result))
    assert.equal(result.results[0].alreadyThere, true)
    assert.deepEqual(calls, [], 'same-workspace move must not detach or re-attach')
    assert.deepEqual(fixture.oldWorkspace.sessionIds, [fixture.id])
    assert.deepEqual(fixture.newWorkspace.sessionIds, [])
    assert.ok(await currentLogFile(fixture.sourceDir))
    assert.equal(await currentLogFile(join(fixture.root, projectKey(fixture.newCwd), fixture.id)), undefined)
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('cold title apply appends the official session/title event', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const result = await service.applyTitle(fixture.id, '  Cold title  ')
    assert.equal(result.mode, 'cold')
    assert.equal(result.title, 'Cold title')
    const log = await currentLogFile(fixture.sourceDir)
    const lines = await readLog(log.path)
    const title = lines.find((line) => line.type === 'session/title')
    assert.ok(title)
    assert.deepEqual(title.data, { title: 'Cold title', messageSeqs: [], source: { kind: 'user' } })
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('preview reports conversation only and counts injected messages', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture({
    events: [
      {
        type: 'user/message',
        seq: 0,
        time: 1,
        data: {
          role: 'user',
          content: [{ type: 'text', text: 'the real question' }],
          source: { kind: 'user', rpcId: 'r1' },
        },
      },
      {
        type: 'assistant/message',
        seq: 1,
        time: 2,
        data: { message: { content: [{ type: 'text', text: 'the answer' }] } },
      },
      {
        type: 'user/message',
        seq: 2,
        time: 3,
        data: {
          role: 'user',
          content: [{ type: 'text', text: 'Time sampled while preparing turn 1' }],
          source: { kind: 'time-context', form: 'snapshot' },
        },
      },
      {
        type: 'user/message',
        seq: 3,
        time: 4,
        data: {
          role: 'user',
          content: [{ type: 'text', text: 'MNEMON RUNTIME MEMORY SNAPSHOT' }],
          source: { kind: 'dsh-mnemon', form: 'memory-snapshot' },
        },
      },
    ],
  })
  try {
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const value = await service.preview(fixture.id, 10)
    assert.deepEqual(value.messages.map((message) => message.role), ['user', 'assistant'])
    assert.deepEqual(value.messages.map((message) => message.text), ['the real question', 'the answer'])
    assert.equal(value.skipped, 2)
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('unarchive reports the worktrees its archive removed', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture({
    events: [
      {
        type: 'plugin:worktree/created',
        seq: 0,
        time: 1,
        ignorable: true,
        data: { path: '/tmp/dsm-wt', branch: 'feat', baseCommit: 'c0', repositoryRoot: '/repo' },
      },
      {
        type: 'user/message',
        seq: 1,
        time: 2,
        data: { content: [{ type: 'text', text: 'hello' }] },
      },
    ],
    services: { worktrees: {} },
  })
  try {
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const value = await service.unarchive([fixture.id])
    assert.equal(value.totals.succeeded, 1)
    assert.equal(value.worktrees.supported, true)
    assert.equal(value.worktrees.totals.worktrees, 1)
    assert.deepEqual(value.worktrees.rows[0].worktrees, [{ path: '/tmp/dsm-wt', branch: 'feat' }])
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})

test('the worktree preview is unsupported without the worktree service', { skip: !HAS_ZSTD }, async () => {
  const fixture = await makeFixture()
  try {
    const service = createService(fixture.ctx, normalizeConfig({ sessionsRoot: fixture.root }))
    const value = await service.worktrees([fixture.id])
    assert.equal(value.supported, false)
    assert.deepEqual(value.totals, { sessions: 0, worktrees: 0, unknown: 0 })
  } finally {
    await rm(fixture.base, { recursive: true, force: true })
  }
})
