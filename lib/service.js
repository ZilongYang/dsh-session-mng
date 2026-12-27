/**
 * Session-management operations.
 *
 * Every mutation is serialized through one lock: the shipped workspace
 * registry and the JSONL store were not designed for two plugin-initiated
 * moves/deletes at once, and a retried double-click must not race itself. The
 * title *proposal* is read-only and runs outside the lock; only applying a
 * title takes it.
 *
 * @module dsh-session-mng/service
 */

import { SessionMngError, messageOf } from './errors.js'
import {
  buildBlanks,
  buildDetail,
  buildOverview,
  buildPage,
  buildSearchGroups,
  catalogAvailable,
  createLegacyCatalogCache,
  decorateRows,
  fromContext,
  misplacedRows,
  readPageTitles,
  SORTS,
  TABS,
  UNGROUPED,
} from './catalog.js'
import { isConversationalUserMessage, normalizeTitle, proposeTitle, textOfEvent } from './title.js'
import { buildState, classifySession } from './state.js'
import { detectWorktrees } from './worktrees.js'
import {
  defaultSessionsRoot,
  dirSize,
  findSessionDirs,
  finalizeMove,
  pathExists,
  readLogFactsBatch,
  readLogStartedBatch,
  removeStagedDelete,
  restoreStagedDelete,
  stageDelete,
  stageMove,
  tempRootFor,
  rollbackMove,
  rootOfSessionDir,
  sessionDirFromLocate,
  zstdAvailable,
} from './store-jsonl.js'
import {
  canReconcileMove,
  cleanupDeletedRegistry,
  findOwningWorkspace,
  reconcileMove,
  restoreDeletedRegistry,
  rollbackMoveReconcile,
} from './workspace-sync.js'
import { workspacePath, workspaceStatus } from './workspace-compat.js'

/** Hard ceiling on one cascade delete, regardless of maxBatch. */
const MAX_DELETE_TOTAL = 500

/** How long one slow-path `buildState` result may serve catalog reads. */
const LEGACY_TTL_MS = 30_000

/** How long a locally written cold title outranks the host projection cache. */
const TITLE_OVERRIDE_TTL_MS = 5 * 60_000

/** How long a log-derived "still blank" answer may be reused. */
const BLANK_UNKNOWN_TTL_MS = 30_000

/** Hard budget for the one O(n) size scan behind `GET /sizes`. */
const SIZE_SCAN_TIMEOUT_MS = 20_000

/** Load-time defaults; a patch entry's `config` overrides them field by field. */
export const DEFAULT_CONFIG = {
  maxBatch: 50,
  maxMoveBatch: 20,
  titleTimeoutMs: 30_000,
  titleMaxInputBytes: 32 * 1024,
  titleMaxOutputTokens: 256,
  titleMaxBytes: 120,
  allowRemote: false,
  sessionsRoot: '',
  sizesTtlMs: 60_000,
  sizeScanMax: 20_000,
  pageLimitMax: 50,
  worktreeScanMaxBytes: 8 * 1024 * 1024,
}

/** Clamp one integer config field. */
function integer(value, fallback, min, max) {
  if (!Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

/** Resolve a partial config onto defaults with bounds applied. */
export function normalizeConfig(input) {
  const src = input !== null && typeof input === 'object' ? input : {}
  return {
    maxBatch: integer(src.maxBatch, DEFAULT_CONFIG.maxBatch, 1, 200),
    maxMoveBatch: integer(src.maxMoveBatch, DEFAULT_CONFIG.maxMoveBatch, 1, 100),
    titleTimeoutMs: integer(src.titleTimeoutMs, DEFAULT_CONFIG.titleTimeoutMs, 2_000, 120_000),
    titleMaxInputBytes: integer(src.titleMaxInputBytes, DEFAULT_CONFIG.titleMaxInputBytes, 2_048, 128 * 1024),
    titleMaxOutputTokens: integer(src.titleMaxOutputTokens, DEFAULT_CONFIG.titleMaxOutputTokens, 32, 2_048),
    titleMaxBytes: integer(src.titleMaxBytes, DEFAULT_CONFIG.titleMaxBytes, 16, 512),
    allowRemote: src.allowRemote === true,
    sessionsRoot: typeof src.sessionsRoot === 'string' ? src.sessionsRoot : '',
    sizesTtlMs: integer(src.sizesTtlMs, DEFAULT_CONFIG.sizesTtlMs, 1_000, 3_600_000),
    sizeScanMax: integer(src.sizeScanMax, DEFAULT_CONFIG.sizeScanMax, 100, 1_000_000),
    pageLimitMax: integer(src.pageLimitMax, DEFAULT_CONFIG.pageLimitMax, 1, 200),
    worktreeScanMaxBytes: integer(
      src.worktreeScanMaxBytes,
      DEFAULT_CONFIG.worktreeScanMaxBytes,
      64 * 1024,
      512 * 1024 * 1024,
    ),
  }
}

/** Interpret one query flag: `1`/`true`, `0`/`false`, or the fallback. */
function flagOf(value, fallback = false) {
  if (value === undefined || value === null) return fallback
  if (value === true || value === '1' || value === 'true') return true
  if (value === false || value === '0' || value === 'false') return false
  return fallback
}

/** Validate one enumerated query value against its allowed set. */
function choiceOf(value, allowed, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new SessionMngError('bad-request', `${label} must be one of: ${[...allowed].join(', ')}`, 400)
  }
  return value
}

/** Validate the workspace selector of one page request. */
function workspaceSelector(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  if (id === '') {
    throw new SessionMngError('bad-request', 'workspaceId is required (a workspace id or "ungrouped")', 400)
  }
  return id
}

/** Read a service without declaring it as a hard dependency. */
function serviceOf(ctx, name) {
  try {
    return ctx.get?.(name)
  } catch {
    return undefined
  }
}

/** Wire code / details for one thrown value. */
function resultError(error) {
  if (error instanceof SessionMngError) {
    return { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) }
  }
  const name = typeof error?.name === 'string' ? error.name : ''
  if (name.includes('ActiveSession') || Array.isArray(error?.activity)) {
    return { code: 'session-active', message: messageOf(error), ...(error?.activity === undefined ? {} : { details: { activity: error.activity } }) }
  }
  if (name.includes('UnknownSession')) return { code: 'not-found', message: messageOf(error) }
  if (name.includes('NotFound')) return { code: 'not-found', message: messageOf(error) }
  if (name.includes('AlreadyOwned') || /owned|writer/i.test(messageOf(error))) {
    return { code: 'session-writer-held', message: messageOf(error) }
  }
  return { code: typeof error?.code === 'string' ? error.code : 'internal', message: messageOf(error) }
}

/** Serialize mutations; reads stay outside. */
function createLock() {
  let tail = Promise.resolve()
  return (fn) => {
    const next = tail.then(fn, fn)
    tail = next.then(
      () => {},
      () => {},
    )
    return next
  }
}

/** Validate one session id. */
function normalizeId(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  if (id === '') throw new SessionMngError('bad-request', 'sessionId must be a non-empty string', 400)
  if (id.includes('/') || id.includes('\\') || id.includes('\0')) {
    throw new SessionMngError('bad-request', 'sessionId contains an invalid path character', 400)
  }
  return id
}

/** Validate one id batch. */
function normalizeIds(value, max, label = 'sessionIds') {
  if (!Array.isArray(value)) throw new SessionMngError('bad-request', `${label} must be an array`, 400)
  const ids = [...new Set(value.map((item) => normalizeId(item)))]
  if (ids.length === 0) throw new SessionMngError('bad-request', `${label} must not be empty`, 400)
  if (ids.length > max) {
    throw new SessionMngError('too-many', `at most ${max} sessions are allowed in one request`, 400, { max })
  }
  return ids
}

/**
 * Walk a lineage tree, splitting descendants into the two kinds the plugin
 * treats differently.
 *
 * - `subagents` — delegation sessions; they belong to the root and are
 *   cascaded with it.
 * - `forks` — ordinary branches (including historical logs that still record
 *   a parent). They are independent user sessions, so the walk records one and
 *   stops: nothing below it may be cascaded with the root.
 *
 * @param {object} node - one `SessionLineageNode` returned by `traceSession`.
 * @param {{ subagents: object[], forks: object[] }} out - accumulator.
 */
function partitionDescendants(node, out) {
  for (const child of node?.descendants ?? []) {
    const record = child?.session
    const id = record?.header?.id
    if (typeof id !== 'string') continue
    if (classifySession(record.header) === 'subagent') {
      out.subagents.push(record)
      partitionDescendants(child, out)
    } else {
      out.forks.push(record)
    }
  }
  return out
}

/** Result envelope for one batch. */
function summarize(results) {
  const succeeded = results.filter((item) => item.ok).length
  return {
    totals: {
      requested: results.length,
      succeeded,
      failed: results.length - succeeded,
    },
    results,
  }
}

/**
 * Build the plugin's operation set.
 *
 * @param {object} ctx
 * @param {object} config - already normalized.
 */
export function createService(ctx, config) {
  const withLock = createLock()

  // -------------------------------------------------------------------------
  // Process-local read memory
  //
  // `deletedIds` and `titleOverrides` exist because two host facts can lag a
  // write this plugin just made: the registry keeps a deleted session's header
  // until the next restart, and a cold title only reaches the projection cache
  // on its next fold. They are reconciled (never authoritative) and bounded by
  // a TTL or by the next `/sizes` scan.
  // -------------------------------------------------------------------------

  /** Ids this process deleted; filtered from the catalog until reconciliation. */
  const deletedIds = new Set()
  /** Titles this process wrote, preferred until the host projection catches up. */
  const titleOverrides = new Map()
  /** Blank facts derived from logs when the projection cache cannot say. */
  const blankResolutions = new Map()
  /** One all-store size snapshot: TTL-cached, shared by pages and `/sizes`. */
  const sizeState = { at: 0, byId: new Map(), inflight: undefined, epoch: 0 }
  /** Slow-path `buildState` catalogue, memoized for hosts without the seams. */
  const legacyCatalog = createLegacyCatalogCache(ctx, config, LEGACY_TTL_MS)

  /**
   * Drop every process-local read cache after a mutation.
   *
   * The catalog itself holds no cache (it is rebuilt per request from memory),
   * so only the two things that outlive a request are cleared: the size
   * snapshot and the slow-path state. Both would otherwise answer a fresh
   * request with pre-mutation numbers.
   */
  const invalidateReadCaches = () => {
    sizeState.epoch += 1
    sizeState.at = 0
    sizeState.byId = new Map()
    sizeState.inflight = undefined
    legacyCatalog.invalidate()
    blankResolutions.clear()
  }

  const persistence = () => ctx.sessionPersistence
  const registry = () => ctx.workspaceRegistry
  const query = () => ctx.sessionQuery

  const sessionsRoot = () => config.sessionsRoot || defaultSessionsRoot()

  const archivedIds = () => {
    try {
      const value = registry()?.archivedSessionIds
      return Array.isArray(value) ? [...value] : []
    } catch {
      return []
    }
  }

  const readTitle = async (id) => {
    try {
      const snaps = await query().readTitleSnapshots([id])
      const first = Array.isArray(snaps) ? snaps[0] : undefined
      if (first?.status !== 'fulfilled') return ''
      const title = first.value?.title?.title
      return typeof title === 'string' ? title : ''
    } catch {
      return ''
    }
  }

  const descendantsOf = async (id) => {
    const trace = query()?.traceSession
    if (typeof trace !== 'function') {
      throw new SessionMngError('trace-unavailable', 'this DSH build cannot trace session lineage', 501)
    }
    try {
      const lineage = await trace.call(query(), id)
      return partitionDescendants(lineage, { subagents: [], forks: [] })
    } catch (error) {
      throw new SessionMngError('trace-failed', `could not trace descendants of "${id}": ${messageOf(error)}`, 500)
    }
  }

  /** Stop an attached/running agent before touching its log. */
  const stopAgent = async (id) => {
    const agents = serviceOf(ctx, 'agents')
    let agent
    try {
      agent = agents?.get?.(id)
    } catch {
      agent = undefined
    }
    if (agent === undefined) return false
    const running = agent.status === 'running' || agent.running === true
    if (!running) return false
    if (typeof agent.cancel !== 'function') {
      throw new SessionMngError('session-running', `session "${id}" is running and cannot be stopped by this DSH build`, 409)
    }
    try {
      agent.cancel({ kind: 'disposed' })
      if (typeof agent.whenIdle === 'function') await agent.whenIdle()
      return true
    } catch (error) {
      throw new SessionMngError('session-running', `could not stop session "${id}": ${messageOf(error)}`, 409)
    }
  }

  const workspaceOfId = (id) => {
    try {
      return findOwningWorkspace(registry(), id)
    } catch {
      return undefined
    }
  }

  const workspaceById = (workspaceId) => {
    try {
      return registry()?.get?.(workspaceId)
    } catch {
      return undefined
    }
  }

  /** Locate the one directory holding a session, or throw. */
  const dirsOf = async (id, cwd) => {
    const dirs = await findSessionDirs({
      persistence: persistence(),
      id,
      cwd,
      root: sessionsRoot(),
    })
    if (dirs.length === 0) throw new SessionMngError('not-found', `no stored session directory for "${id}"`, 404)
    if (dirs.length > 1) {
      throw new SessionMngError('duplicate-session', `session "${id}" exists in ${dirs.length} project directories`, 409, {
        dirs,
      })
    }
    return dirs[0]
  }

  // -------------------------------------------------------------------------
  // Listing / preview
  // -------------------------------------------------------------------------

  const state = (options = {}) =>
    buildState(ctx, config, {
      includeSubagents: options.includeSubagents === true,
      signal: options.signal,
    })

  const preview = async (sessionId, count) => {
    const id = normalizeId(sessionId)
    const limit = Number.isFinite(count) ? Math.max(1, Math.min(10, Math.trunc(count))) : 10
    let events = []
    try {
      const surface = await query().readSurface(id)
      events = Array.isArray(surface?.events) ? surface.events : []
    } catch {
      try {
        const log = await query().readSession(id)
        events = Array.isArray(log?.events) ? log.events : []
      } catch (error) {
        throw new SessionMngError('not-found', `could not read session "${id}": ${messageOf(error)}`, 404)
      }
    }
    const messages = []
    // Injected context is not conversation: showing it in "recent messages"
    // buries the user's own words under the same reminders the model sees.
    let skipped = 0
    for (let index = events.length - 1; index >= 0 && messages.length < limit; index -= 1) {
      const event = events[index]
      const text = textOfEvent(event)
      if (text === '') continue
      if (event.type === 'user/message' && !isConversationalUserMessage(event)) {
        skipped += 1
        continue
      }
      messages.push({
        role: event.type === 'user/message' ? 'user' : 'assistant',
        text: text.replace(/\s+/gu, ' ').slice(0, 2000),
        time: typeof event.time === 'number' ? event.time : 0,
      })
    }
    messages.reverse()
    // `skipped` counts the injected messages passed while filling this window.
    return { messages, total: messages.length, skipped }
  }

  // -------------------------------------------------------------------------
  // Titles
  // -------------------------------------------------------------------------

  const propose = async (sessionId, signal) => {
    const id = normalizeId(sessionId)
    return proposeTitle(ctx, id, config, signal)
  }

  const applyTitle = async (sessionId, title) => {
    const id = normalizeId(sessionId)
    const normalized = normalizeTitle(title, config.titleMaxBytes)
    if (normalized === '') throw new SessionMngError('title-invalid', 'session title must contain visible characters', 400)

    return withLock(async () => {
      let live
      try {
        live = ctx.sessions?.get?.(id)
      } catch {
        live = undefined
      }
      if (live !== undefined) {
        const titles = ctx.sessionTitle
        if (titles === undefined) throw new SessionMngError('unsupported-host', 'this deployment mounts no session-title service', 501)
        try {
          const accepted = titles.rename(live, normalized)
          titleOverrides.set(id, { title: accepted.title, at: Date.now() })
          invalidateReadCaches()
          return { title: accepted.title, seq: accepted.eventSeq, mode: 'live' }
        } catch (error) {
          if (String(error?.name).includes('TitleInvalid')) {
            throw new SessionMngError('title-invalid', messageOf(error), 400)
          }
          throw error
        }
      }

      const store = persistence()
      if (store === undefined || typeof store.open !== 'function') {
        throw new SessionMngError('unsupported-backend', 'this deployment has no writable session persistence', 501)
      }
      let handle
      try {
        handle = await store.open(id, 'write')
      } catch (error) {
        const mapped = resultError(error)
        throw new SessionMngError(mapped.code === 'internal' ? 'session-writer-held' : mapped.code, messageOf(error), 409)
      }
      let result
      try {
        const { events } = await handle.read()
        const list = Array.isArray(events) ? events : []
        let latestTitle = ''
        let latestSeq = -1
        let maxSeq = -1
        for (let index = list.length - 1; index >= 0; index -= 1) {
          const event = list[index]
          if (typeof event?.seq !== 'number') continue
          if (event.seq > maxSeq) maxSeq = event.seq
          if (latestSeq < 0 && event.type === 'session/title') {
            latestTitle = typeof event.data?.title === 'string' ? event.data.title : ''
            latestSeq = event.seq
          }
        }
        if (latestTitle === normalized && latestSeq >= 0) {
          result = { title: normalized, seq: latestSeq, mode: 'cold', noop: true }
        } else {
          const seq = maxSeq + 1
          await handle.append([
            {
              type: 'session/title',
              seq,
              time: Date.now(),
              data: { title: normalized, messageSeqs: [], source: { kind: 'user' } },
            },
          ])
          await handle.flush()
          result = { title: normalized, seq, mode: 'cold' }
        }
      } finally {
        await handle?.close?.().catch?.(() => {})
      }
      const actual = await readTitle(id)
      if (actual !== normalized) {
        throw new SessionMngError('title-verify-failed', 'the title event did not read back after the write', 500, {
          expected: normalized,
          actual,
        })
      }
      titleOverrides.set(id, { title: normalized, at: Date.now() })
      invalidateReadCaches()
      return result
    })
  }

  // -------------------------------------------------------------------------
  // Archive / restore
  // -------------------------------------------------------------------------

  const archive = async (sessionIds, stopActivity = false) => {
    const ids = normalizeIds(sessionIds, config.maxBatch)
    const store = registry()
    if (store === undefined) throw new SessionMngError('unsupported-host', 'workspace registry is unavailable', 501)
    const results = []
    for (const id of ids) {
      try {
        await store.archiveSession(id, stopActivity === true ? { stopActivity: true } : {})
        results.push({ sessionId: id, ok: true })
      } catch (error) {
        results.push({ sessionId: id, ok: false, error: resultError(error) })
      }
    }
    if (results.some((item) => item.ok)) invalidateReadCaches()
    return summarize(results)
  }

  const unarchive = async (sessionIds) => {
    const ids = normalizeIds(sessionIds, config.maxBatch)
    const store = registry()
    if (store === undefined) throw new SessionMngError('unsupported-host', 'workspace registry is unavailable', 501)
    const results = []
    for (const id of ids) {
      try {
        await store.unarchiveSession(id)
        results.push({ sessionId: id, ok: true })
      } catch (error) {
        results.push({ sessionId: id, ok: false, error: resultError(error) })
      }
    }
    if (results.some((item) => item.ok)) invalidateReadCaches()
    const summary = summarize(results)
    // Restoring does not bring back a checkout the host removed at archive
    // time: the branch survives, the directory does not. Report that instead of
    // letting the restored session look complete.
    const restored = results.filter((item) => item.ok === true).map((item) => item.sessionId)
    if (restored.length > 0) {
      try {
        const detected = await detectWorktrees(ctx, restored, config)
        if (detected.supported) summary.worktrees = detected
      } catch {
        // The hint is advisory; a failed detection must not fail the restore.
      }
    }
    return summary
  }

  // -------------------------------------------------------------------------
  // Worktree-creation preview (archive safety net)
  // -------------------------------------------------------------------------

  /**
   * Report the checkouts archiving these sessions would delete. Read-only: it
   * reads the live projection, the persisted projection, or a bounded log scan,
   * and answers `unknown` rather than guessing.
   */
  const worktrees = async (sessionIds) => {
    const ids = normalizeIds(sessionIds, config.maxBatch)
    return await detectWorktrees(ctx, ids, config)
  }

  // -------------------------------------------------------------------------
  // Delete
  // -------------------------------------------------------------------------

  const deletePreview = async (sessionIds) => {
    const ids = normalizeIds(sessionIds, config.maxBatch)
    const store = persistence()
    if (store === undefined || typeof store.stat !== 'function' || typeof store.locate !== 'function') {
      throw new SessionMngError('unsupported-backend', 'permanent deletion requires the local JSONL session backend', 501)
    }
    const archived = new Set(archivedIds())
    const selected = new Set(ids)
    const roots = []
    const errors = []
    const sessions = []
    // Ordinary forks are independent sessions: they keep their own log when a
    // parent is deleted and only lose the "from <parent>" label. Collect them
    // separately so the confirmation can say so instead of silently cascading
    // a user branch. A fork selected in this same batch is deleted on its own.
    const forkChildren = []
    const forkSeen = new Set()
    for (const rootId of ids) {
      try {
        if (!archived.has(rootId)) {
          throw new SessionMngError('archived-required', 'only archived sessions can be permanently deleted', 409, {
            sessionId: rootId,
          })
        }
        const snapshot = await store.stat(rootId)
        const header = snapshot?.header
        if (header === undefined) throw new SessionMngError('not-found', `session "${rootId}" is not stored`, 404)
        const lineage = await descendantsOf(rootId)
        const all = [rootId, ...lineage.subagents.map((record) => record.header.id).filter((id) => id !== rootId)]
        for (const record of lineage.forks) {
          const forkId = record.header.id
          if (selected.has(forkId) || forkSeen.has(forkId)) continue
          forkSeen.add(forkId)
          forkChildren.push({
            id: forkId,
            parentId: record.header.parentSession ?? rootId,
            title: await readTitle(forkId),
          })
        }
        const rootRow = {
          id: rootId,
          title: await readTitle(rootId),
          archived: true,
          descendantCount: all.length - 1,
          sessions: [],
          bytes: 0,
        }
        for (const id of all) {
          const targetHeader = id === rootId ? header : (await store.stat(id).catch(() => undefined))?.header
          let dir
          try {
            dir = await dirsOf(id, targetHeader?.cwd)
          } catch {
            dir = undefined
          }
          const bytes = dir === undefined ? 0 : await dirSize(dir)
          let readable = false
          try {
            await query().readSession(id)
            readable = true
          } catch {
            readable = false
          }
          const row = {
            id,
            title: id === rootId ? rootRow.title : '',
            dir: dir ?? null,
            bytes,
            descendant: id !== rootId,
            archived: archived.has(id),
            live: ctx.sessions?.get?.(id) !== undefined,
            running:
              serviceOf(ctx, 'agents')?.get?.(id)?.status === 'running' ||
              serviceOf(ctx, 'agents')?.get?.(id)?.running === true,
            readable,
            missing: dir === undefined,
          }
          rootRow.sessions.push(row)
          rootRow.bytes += bytes
          sessions.push(row)
        }
        roots.push(rootRow)
      } catch (error) {
        errors.push({ sessionId: rootId, ...resultError(error) })
      }
    }
    return {
      roots,
      errors,
      sessions,
      descendantCount: roots.reduce((sum, root) => sum + root.descendantCount, 0),
      forkChildren,
      totalBytes: sessions.reduce((sum, row) => sum + row.bytes, 0),
    }
  }

  const remove = async (sessionIds, confirm) => {
    if (confirm !== true) throw new SessionMngError('confirm-required', 'permanent deletion requires confirm: true', 400)
    const roots = normalizeIds(sessionIds, config.maxBatch)
    const store = persistence()
    if (store === undefined || typeof store.stat !== 'function' || typeof store.locate !== 'function') {
      throw new SessionMngError('unsupported-backend', 'permanent deletion requires the local JSONL session backend', 501)
    }

    return withLock(async () => {
      const archived = new Set(archivedIds())
      const records = []
      const seen = new Set()
      const failures = new Map()

      for (const rootId of roots) {
        if (!archived.has(rootId)) {
          failures.set(rootId, {
            sessionId: rootId,
            ok: false,
            error: { code: 'archived-required', message: 'only archived sessions can be permanently deleted' },
          })
          continue
        }
        let lineage
        try {
          lineage = await descendantsOf(rootId)
        } catch (error) {
          failures.set(rootId, { sessionId: rootId, ok: false, error: resultError(error) })
          continue
        }
        // Only delegation sessions are cascaded. An ordinary fork (including a
        // historical log that still records a parent) is an independent user
        // session and stays where it is.
        for (const id of [rootId, ...lineage.subagents.map((record) => record.header.id)]) {
          if (seen.has(id)) continue
          seen.add(id)
          const snapshot = await store.stat(id).catch(() => undefined)
          const header = snapshot?.header
          let dir
          if (header !== undefined) {
            try {
              dir = await dirsOf(id, header.cwd)
            } catch {
              dir = undefined
            }
          }
          records.push({
            id,
            header,
            dir,
            bytes: dir === undefined ? 0 : await dirSize(dir),
            owner: workspaceOfId(id),
            archived: archived.has(id),
            rootId,
          })
        }
      }

      if (records.length === 0) return summarize([...failures.values()])
      if (records.length > MAX_DELETE_TOTAL) {
        throw new SessionMngError('too-many', `at most ${MAX_DELETE_TOTAL} sessions (including descendants) can be deleted at once`, 400, {
          max: MAX_DELETE_TOTAL,
        })
      }

      // A live Session keeps its in-memory object after its log is deleted,
      // which would leave a ghost row until the process restarts. Refuse it
      // and name the remedy instead of deleting under a running object.
      for (const record of records) {
        if (ctx.sessions?.get?.(record.id) !== undefined) {
          throw new SessionMngError(
            'session-live',
            `session "${record.id}" is open in this DSH process; restart DSH and retry the deletion`,
            409,
            { sessionId: record.id },
          )
        }
        const agent = serviceOf(ctx, 'agents')?.get?.(record.id)
        if (agent?.status === 'running' || agent?.running === true) {
          throw new SessionMngError('session-running', `session "${record.id}" is running; stop it before deleting`, 409, {
            sessionId: record.id,
          })
        }
      }

      const existing = records.filter((record) => record.dir !== undefined)
      const tempRoot = existing.length > 0 ? tempRootFor(rootOfSessionDir(existing[0].dir)) : tempRootFor(sessionsRoot())
      const staged = await stageDelete({
        dirs: existing.map((record) => ({ id: record.id, dir: record.dir })),
        tempRoot,
        batchId: Date.now().toString(36),
      })

      try {
        const cleanupFailures = await cleanupDeletedRegistry({
          registry: registry(),
          records: records.map((record) => ({
            id: record.id,
            owner: record.owner,
            archived: record.archived,
          })),
        })
        if (cleanupFailures.length > 0) {
          const restoreFailures = await restoreStagedDelete(staged)
          const registryRestore = await restoreDeletedRegistry({
            registry: registry(),
            records: records.map((record) => ({ id: record.id, owner: record.owner, archived: record.archived })),
          })
          throw new SessionMngError(
            'registry-cleanup-failed',
            'could not detach every session from its workspace; the files were restored',
            500,
            { cleanupFailures, restoreFailures, registryRestore },
          )
        }
      } catch (error) {
        if (!(error instanceof SessionMngError)) {
          await restoreStagedDelete(staged).catch(() => {})
          await restoreDeletedRegistry({
            registry: registry(),
            records: records.map((record) => ({ id: record.id, owner: record.owner, archived: record.archived })),
          }).catch(() => {})
        }
        throw error
      }

      const leftovers = await removeStagedDelete(staged)
      if (leftovers.length > 0) {
        throw new SessionMngError('leftover-trash', 'session logs were detached but some files could not be removed', 500, {
          leftovers,
        })
      }

      // The registry caches headers at startup and keeps the deleted session's
      // slot until the next restart. Remember what this process removed so the
      // catalog stops listing it (a ghost row would offer buttons that 404),
      // and clear the cached header when that seam is writable.
      for (const record of records) {
        deletedIds.add(record.id)
        try {
          registry()?.headers?.delete?.(record.id)
        } catch {
          // A read-only header cache only costs a stale row until `/sizes`.
        }
      }
      invalidateReadCaches()

      const results = []
      for (const rootId of roots) {
        const failure = failures.get(rootId)
        if (failure !== undefined) {
          results.push(failure)
          continue
        }
        const members = records.filter((record) => record.rootId === rootId)
        results.push({
          sessionId: rootId,
          ok: true,
          deleted: members.length,
          descendants: members.filter((record) => record.id !== rootId).length,
          bytes: members.reduce((sum, record) => sum + record.bytes, 0),
          alreadyGone: members.every((record) => record.dir === undefined),
          ...(members.length === 0 ? { coveredByAnotherRoot: true } : {}),
        })
      }
      return summarize(results)
    })
  }

  // -------------------------------------------------------------------------
  // Move
  // -------------------------------------------------------------------------

  const move = async (sessionIds, workspaceId) => {
    const ids = normalizeIds(sessionIds, config.maxMoveBatch)
    if (typeof workspaceId !== 'string' || workspaceId.trim() === '') {
      throw new SessionMngError('bad-request', 'workspaceId must be a non-empty string', 400)
    }
    const store = registry()
    if (store === undefined) throw new SessionMngError('unsupported-host', 'workspace registry is unavailable', 501)
    const target = workspaceById(workspaceId.trim())
    if (target === undefined) throw new SessionMngError('workspace-not-found', `unknown workspace "${workspaceId}"`, 404)
    const targetPath = workspacePath(store, target)
    const targetStatus = targetPath === undefined ? 'missing-dir' : await workspaceStatus(store, target)
    if (targetStatus !== 'ok') {
      throw new SessionMngError('workspace-missing', `workspace directory is not available: ${targetPath}`, 409, {
        workspaceId: target.id,
        path: targetPath,
      })
    }
    if (!zstdAvailable()) {
      throw new SessionMngError('unsupported-node', 'moving a session needs Node.js with Zstandard support (>=22.15)', 501)
    }
    if (!canReconcileMove(store)) {
      throw new SessionMngError(
        'unsupported-registry',
        'this DSH version no longer exposes the workspace header cache needed for a restart-free move',
        501,
        { dsh: '0.2.1-rc.2' },
      )
    }

    const results = []
    await withLock(async () => {
      for (const id of ids) {
        try {
          results.push(await moveOne(id, target))
        } catch (error) {
          results.push({ sessionId: id, ok: false, error: resultError(error) })
        }
      }
    })
    if (results.some((item) => item.ok)) invalidateReadCaches()
    return summarize(results)
  }

  /**
   * Validate one member of a move family before any byte moves.
   *
   * Every member is checked first, so a family with one live or running member
   * is refused as a whole instead of leaving a half-moved branch behind.
   *
   * @param {string} id - session id.
   * @param {object} header - stored header of that session.
   * @param {object} target - target workspace entity.
   * @returns {Promise<{id: string, header: object, source: object|undefined, sourceDir: string, targetDir: string}>}
   */
  async function planMember(id, header, target) {
    const store = persistence()
    if (typeof header.cwd !== 'string' || header.cwd === '') {
      throw new SessionMngError('no-cwd', `session "${id}" has no recorded working directory, so it cannot be moved`, 409, {
        sessionId: id,
      })
    }
    if (ctx.sessions?.get?.(id) !== undefined) {
      throw new SessionMngError(
        'session-live',
        `session "${id}" is open in the running DSH process; restart DSH and retry the move`,
        409,
        { sessionId: id },
      )
    }
    if (serviceOf(ctx, 'agents')?.get?.(id)?.status === 'running') {
      throw new SessionMngError('session-running', `session "${id}" is running; stop it before moving`, 409, {
        sessionId: id,
      })
    }
    const sourceDir = await dirsOf(id, header.cwd)
    const targetDir = sessionDirFromLocate(store, id, workspacePath(registry(), target))
    if (targetDir === undefined) {
      throw new SessionMngError('unsupported-backend', 'the session backend cannot locate a target directory', 501)
    }
    return { id, header, source: workspaceOfId(id), sourceDir, targetDir }
  }

  /**
   * Relocate one already-validated cold member: rewrite its log header, move
   * its directory and reconcile the workspace ledger. Throws after restoring
   * its own bytes and cache entry.
   *
   * @param {{id: string, header: object, source: object|undefined, sourceDir: string, targetDir: string}} member
   * @param {object} target - target workspace entity.
   * @returns {Promise<{member: object, staged: object|undefined, alreadyThere: boolean}>}
   */
  async function relocateMember(member, target) {
    const { id, header, source, sourceDir, targetDir } = member
    if (targetDir === sourceDir) {
      // Bytes are already in the target project directory; only the ledger and
      // the cache may disagree.
      await reconcileMove({ registry: registry(), id, oldHeader: header, newHeader: header, source, target })
      return { member, staged: undefined, alreadyThere: true }
    }
    const store = persistence()
    // Prove the log is readable and that no other process is writing it before
    // touching a single byte.
    let original
    try {
      original = await query().readSession(id)
    } catch (error) {
      throw new SessionMngError('unreadable-session', `could not replay session "${id}": ${messageOf(error)}`, 422, {
        sessionId: id,
      })
    }
    const originalCount = Array.isArray(original?.events) ? original.events.length : 0
    let lease
    try {
      lease = await store.open(id, 'write')
    } catch (error) {
      throw new SessionMngError('session-writer-held', `session "${id}" is being written by another process: ${messageOf(error)}`, 409, {
        sessionId: id,
      })
    }
    await lease.close().catch(() => {})

    const root = rootOfSessionDir(sourceDir)
    const targetPath = workspacePath(registry(), target)
    const staged = await stageMove({
      sourceDir,
      targetDir,
      tempRoot: tempRootFor(root),
      id,
      newCwd: targetPath,
    })
    try {
      const validation = await query().readSession(id)
      const validatedCwd = validation?.session?.cwd
      const validatedCount = Array.isArray(validation?.events) ? validation.events.length : -1
      if (validatedCwd !== targetPath || validatedCount !== originalCount) {
        throw new SessionMngError('move-verify-failed', 'the moved session did not read back with the expected header and event count', 500, {
          sessionId: id,
          expectedCwd: targetPath,
          actualCwd: validatedCwd,
          expectedEvents: originalCount,
          actualEvents: validatedCount,
        })
      }
      await reconcileMove({
        registry: registry(),
        id,
        oldHeader: header,
        newHeader: staged.header,
        source,
        target,
      })
    } catch (error) {
      await rollbackMoveReconcile({
        registry: registry(),
        id,
        oldHeader: header,
        source,
        target,
        sourcePath: workspacePath(registry(), source) ?? header.cwd,
      })
      try {
        await rollbackMove({ sourceDir, targetDir, backupDir: staged.backupDir })
      } catch (rollbackError) {
        throw new SessionMngError('manual-recovery', 'the move failed and the automatic rollback also failed', 500, {
          sessionId: id,
          sourceDir,
          targetDir,
          backupDir: staged.backupDir,
          cause: messageOf(error),
          rollback: messageOf(rollbackError),
        })
      }
      throw error
    }
    return { member, staged, alreadyThere: false }
  }

  /** Undo one completed member, restoring bytes, cache and ledger. */
  async function undoMember(done, target) {
    const { member, staged } = done
    await rollbackMoveReconcile({
      registry: registry(),
      id: member.id,
      oldHeader: member.header,
      source: member.source,
      target,
      sourcePath: workspacePath(registry(), member.source) ?? member.header.cwd,
    })
    if (staged !== undefined) {
      await rollbackMove({ sourceDir: member.sourceDir, targetDir: member.targetDir, backupDir: staged.backupDir })
    }
  }

  /**
   * Move one cold session and every subagent descendant it owns.
   *
   * Subagent sessions exist only to serve their root, so leaving them behind
   * would strand them in the old project directory. Ordinary forks are
   * independent user sessions and stay where they are.
   *
   * Throws on any failure; the caller converts it.
   */
  async function moveOne(id, target) {
    const store = persistence()
    if (store === undefined || typeof store.stat !== 'function' || typeof store.locate !== 'function') {
      throw new SessionMngError('unsupported-backend', 'moving a session requires the local JSONL session backend', 501)
    }
    const snapshot = await store.stat(id)
    const header = snapshot?.header
    if (header === undefined) throw new SessionMngError('not-found', `session "${id}" is not stored`, 404)
    if (header.origin === 'subagent' || (typeof header.delegationDepth === 'number' && header.delegationDepth >= 1)) {
      throw new SessionMngError('subagent-session', 'subagent sessions are not moved on their own', 409)
    }
    if (header.parentSession !== undefined && header.parentSession !== null) {
      throw new SessionMngError(
        'branch-session',
        "a branch session must stay in its parent's workspace, so it is not moved on its own",
        409,
      )
    }

    // Subagent descendants travel with their root; an ordinary fork (historical
    // or not) is an independent session and stays behind.
    const lineage = await descendantsOf(id)
    const members = [
      { id, header },
      ...lineage.subagents.map((record) => ({ id: record.header.id, header: record.header })),
    ]

    // Validate the whole family before touching any bytes.
    const planned = []
    for (const member of members) planned.push(await planMember(member.id, member.header, target))

    const completed = []
    try {
      for (const member of planned) completed.push(await relocateMember(member, target))
    } catch (error) {
      const rollbackFailures = []
      for (const done of [...completed].reverse()) {
        try {
          await undoMember(done, target)
        } catch (rollbackError) {
          rollbackFailures.push({ sessionId: done.member.id, error: messageOf(rollbackError) })
        }
      }
      if (rollbackFailures.length > 0) {
        throw new SessionMngError('manual-recovery', 'the move failed and the automatic rollback also failed', 500, {
          cause: messageOf(error),
          sessions: completed.map((done) => done.member.id),
          rollback: rollbackFailures,
        })
      }
      throw error
    }

    const leftover = []
    for (const done of completed) {
      if (done.staged === undefined) continue
      try {
        await finalizeMove(done.staged.backupDir)
      } catch (error) {
        leftover.push({ path: done.staged.backupDir, reason: messageOf(error) })
      }
    }
    const root = completed[0]
    const moved = completed.filter((done) => !done.alreadyThere)
    return {
      sessionId: id,
      ok: true,
      moved: moved.length > 0,
      from: root.member.source?.id ?? null,
      to: target.id,
      cwd: { from: header.cwd, to: workspacePath(registry(), target) },
      family: completed.length,
      sessions: completed.map((done) => done.member.id),
      ...(completed.every((done) => done.alreadyThere) ? { alreadyThere: true } : {}),
      ...(moved.length === 0 ? {} : { bytes: moved.reduce((sum, done) => sum + done.staged.bytes, 0) }),
      ...(leftover.length === 0 ? {} : { leftoverBackup: leftover }),
    }
  }

  // -------------------------------------------------------------------------
  // Read surfaces (0.2.0): overview / paged sessions / search / detail / sizes
  // -------------------------------------------------------------------------

  /** One O(n) store scan behind a timeout and an explicit size ceiling. */
  const scanSizes = async (signal) => {
    const store = persistence()
    if (store === undefined || typeof store.list !== 'function') {
      throw new SessionMngError('sizes-pending', 'this deployment has no listable session persistence, so sizes are unavailable', 503)
    }
    const epoch = sizeState.epoch
    const budget = AbortSignal.timeout(SIZE_SCAN_TIMEOUT_MS)
    let combined = budget
    if (signal !== undefined && typeof AbortSignal.any === 'function') {
      try {
        combined = AbortSignal.any([signal, budget])
      } catch {
        combined = budget
      }
    }
    let entries
    try {
      entries = await store.list({ signal: combined })
    } catch (error) {
      throw new SessionMngError('sizes-pending', `could not scan session sizes: ${messageOf(error)}`, 503)
    }
    const list = Array.isArray(entries) ? entries : []
    if (list.length > config.sizeScanMax) {
      throw new SessionMngError(
        'sizes-pending',
        `size scan skipped: ${list.length} stored sessions exceed the configured limit of ${config.sizeScanMax}`,
        503,
        { count: list.length, max: config.sizeScanMax },
      )
    }
    const byId = new Map()
    for (const entry of list) {
      const id = entry?.header?.id
      if (typeof id !== 'string') continue
      byId.set(id, {
        sizeBytes: Number.isFinite(entry.sizeBytes) ? entry.sizeBytes : 0,
        formatStatus: typeof entry.formatStatus === 'string' ? entry.formatStatus : undefined,
      })
    }
    const at = Date.now()
    if (epoch === sizeState.epoch) {
      sizeState.at = at
      sizeState.byId = byId
    }
    // Reconciliation: a store that no longer lists an id we deleted means the
    // ghost marker can go, and a title override past its window has served its
    // purpose (the host projection has caught up by then).
    for (const id of [...deletedIds]) if (!byId.has(id)) deletedIds.delete(id)
    for (const [id, override] of [...titleOverrides]) {
      if (at - override.at > TITLE_OVERRIDE_TTL_MS) titleOverrides.delete(id)
    }
    return { at, byId, cached: false }
  }

  /** The size snapshot, reusing a fresh one and de-duplicating concurrent scans. */
  const ensureSizes = (signal) => {
    if (sizeState.at !== 0 && Date.now() - sizeState.at < config.sizesTtlMs) {
      return Promise.resolve({ at: sizeState.at, byId: sizeState.byId, cached: true })
    }
    if (sizeState.inflight !== undefined) return sizeState.inflight
    const promise = scanSizes(signal).finally(() => {
      sizeState.inflight = undefined
    })
    sizeState.inflight = promise
    return promise
  }

  /**
   * Fill rows whose blankness the projection cache cannot state.
   *
   * A cache written before DSH added `sessionListMetadata` carries no blank
   * flag at all. The catalog reports such a row as `blankKnown: false` and
   * keeps it visible (unknown must never hide a real conversation), which
   * made old empty shells look like normal untitled sessions and kept them
   * out of the blank-session buttons. The log settles it: DSH clears blank
   * on the first `turn/start`, so one streamed scan is authoritative.
   *
   * A "started" answer cannot regress and is kept for the process lifetime;
   * a "still blank" answer is rechecked after {@link BLANK_UNKNOWN_TTL_MS}
   * because the session may get its first prompt.
   */
  const resolveUnknownBlanks = async (catalog, signal) => {
    const pending = []
    for (const row of catalog.rows) {
      if (row.blankKnown === true) continue
      const known = blankResolutions.get(row.id)
      if (known !== undefined && (known.blank === false || Date.now() - known.at < BLANK_UNKNOWN_TTL_MS)) {
        row.blank = known.blank
        row.blankKnown = true
        continue
      }
      pending.push(row)
    }
    if (pending.length === 0 || signal?.aborted === true) return
    const store = persistence()
    if (store === undefined || typeof store.locate !== 'function') return
    const started = await readLogStartedBatch(
      store,
      pending.map((row) => ({ id: row.id, cwd: row.cwd })),
    )
    if (started.size === 0) return
    const at = Date.now()
    for (const row of pending) {
      const value = started.get(row.id)
      if (value === undefined) continue
      const blank = value === false
      blankResolutions.set(row.id, { blank, at })
      row.blank = blank
      row.blankKnown = true
    }
  }

  /**
   * Build one request's catalog: the zero-I/O fast path when the host exposes
   * both seams, otherwise the cached `buildState` slow path. The response shape
   * is identical either way; only `source` and the cost differ.
   */
  const catalogFor = async (options = {}) => {
    const includeSubagents = options.includeSubagents === true
    // An override is only a bridge until the host projection catches up; drop
    // the ones that outlived their window so an external rename converges.
    for (const [id, override] of [...titleOverrides]) {
      if (Date.now() - override.at > TITLE_OVERRIDE_TTL_MS) titleOverrides.delete(id)
    }
    if (!catalogAvailable(ctx)) {
      return legacyCatalog.catalog(includeSubagents, options.signal)
    }
    const catalog = await fromContext(ctx, config, {
      includeSubagents,
      extraIds: options.extraIds,
      deletedIds,
      titleOverrides,
    })
    await resolveUnknownBlanks(catalog, options.signal)
    return catalog
  }

  /** Fill this page's missing titles within the fallback budget. */
  const applyTitles = async (rows, signal) => {
    const ids = rows.filter((row) => row.title === '').map((row) => row.id)
    if (ids.length === 0) return 0
    const titles = await readPageTitles(ctx, ids, signal)
    let pending = 0
    for (const row of rows) {
      if (row.title !== '') continue
      const title = titles.get(row.id)
      if (typeof title === 'string' && title !== '') row.title = title
      else pending += 1
    }
    return pending
  }

  /**
   * Size/format facts for one bounded row set: from the warm `/sizes` snapshot
   * when it covers a row, otherwise one readdir+stat on that row's own log.
   *
   * `cacheOnly` keeps the per-row stat out of surfaces with an unbounded number
   * of groups (search): those read the warm snapshot and leave the rest for the
   * group the user actually expands.
   */
  const factsFor = async (rows, options = {}) => {
    const facts = new Map()
    if (options.sizes === false) return facts
    if (sizeState.at !== 0 && Date.now() - sizeState.at < config.sizesTtlMs) {
      for (const row of rows) {
        const fact = sizeState.byId.get(row.id)
        if (fact !== undefined) facts.set(row.id, fact)
      }
    }
    if (options.cacheOnly === true || options.legacy === true) return facts
    const missing = rows.filter((row) => !facts.has(row.id))
    if (missing.length === 0) return facts
    const store = persistence()
    if (store === undefined || typeof store.locate !== 'function') return facts
    const found = await readLogFactsBatch(
      store,
      missing.map((row) => ({ id: row.id, cwd: row.cwd })),
    )
    for (const [id, fact] of found) facts.set(id, fact)
    return facts
  }

  /** The workspace descriptor the Client renders as a group header. */
  const workspaceDescriptor = (workspace) =>
    workspace === undefined
      ? null
      : {
          id: workspace.id,
          title: workspace.title,
          path: workspace.path,
          status: workspace.status ?? 'unknown',
        }

  /** First-paint counts for every workspace, never a session row. */
  const overview = async (options = {}) => {
    const catalog = await catalogFor({
      includeSubagents: flagOf(options.includeSubagents),
      signal: options.signal,
    })
    return buildOverview(catalog)
  }

  /** One workspace's (or the ungrouped bucket's) paged, branch-aware rows. */
  const sessions = async (params = {}) => {
    const workspaceId = workspaceSelector(params.workspaceId)
    const tab = choiceOf(params.tab, TABS, 'all', 'tab')
    const sort = choiceOf(params.sort, SORTS, 'updated', 'sort')
    const includeBlank = flagOf(params.blank)
    const includeSubagents = flagOf(params.subagents)
    const withSizes = flagOf(params.sizes, true)
    const catalog = await catalogFor({ includeSubagents, signal: params.signal })
    if (workspaceId !== UNGROUPED && !catalog.workspaceById.has(workspaceId)) {
      throw new SessionMngError('workspace-not-found', `unknown workspace "${workspaceId}"`, 404)
    }
    let sizeOf
    if (sort === 'size') {
      const snapshot = await ensureSizes(params.signal)
      sizeOf = (id) => snapshot.byId.get(id)?.sizeBytes ?? 0
    }
    const page = buildPage(catalog, {
      workspaceId,
      tab,
      query: params.query,
      includeBlank,
      sort,
      sizeOf,
      offset: params.offset,
      limit: params.limit,
      limitMax: config.pageLimitMax,
    })
    const titlesPending = await applyTitles(page.rows, params.signal)
    const facts = await factsFor(page.rows, {
      sizes: withSizes,
      legacy: catalog.source === 'legacy',
    })
    return {
      generatedAt: catalog.generatedAt,
      source: catalog.source,
      workspaceId,
      workspace: workspaceDescriptor(page.workspace),
      total: page.total,
      offset: page.offset,
      limit: page.limit,
      hasMore: page.hasMore,
      titlesPending,
      rows: decorateRows(page.rows, facts),
    }
  }

  /** Cross-workspace title/path/id search, one bounded page per hit group. */
  const search = async (params = {}) => {
    const query = typeof params.query === 'string' ? params.query.trim() : ''
    if (query === '') throw new SessionMngError('bad-request', 'query must be a non-empty string', 400)
    if (query.length > 500) throw new SessionMngError('bad-request', 'query must be at most 500 characters', 400)
    const tab = choiceOf(params.tab, TABS, 'all', 'tab')
    const sort = choiceOf(params.sort, SORTS, 'updated', 'sort')
    const includeBlank = flagOf(params.blank)
    const includeSubagents = flagOf(params.subagents)
    const withSizes = flagOf(params.sizes, true)
    const catalog = await catalogFor({ includeSubagents, signal: params.signal })
    let sizeOf
    if (sort === 'size') {
      const snapshot = await ensureSizes(params.signal)
      sizeOf = (id) => snapshot.byId.get(id)?.sizeBytes ?? 0
    }
    const { groups, total } = buildSearchGroups(catalog, {
      query,
      tab,
      includeBlank,
      sort,
      sizeOf,
      limit: params.limitPerGroup,
      limitMax: config.pageLimitMax,
    })
    const decorated = []
    for (const group of groups) {
      // Search may span every workspace: sizes come from the warm snapshot only,
      // never from a stat per hit row across all groups.
      const facts = await factsFor(group.rows, {
        sizes: withSizes,
        cacheOnly: true,
        legacy: catalog.source === 'legacy',
      })
      decorated.push({
        workspaceId: group.workspaceId,
        workspace: workspaceDescriptor(group.workspace),
        total: group.total,
        hasMore: group.hasMore,
        rows: decorateRows(group.rows, facts),
      })
    }
    return { generatedAt: catalog.generatedAt, source: catalog.source, query, total, groups: decorated }
  }

  /** One session's detail row, including relations and the action flags. */
  const session = async (params = {}) => {
    const id = normalizeId(params.id)
    const catalog = await catalogFor({
      includeSubagents: flagOf(params.subagents, true),
      extraIds: [id],
      signal: params.signal,
    })
    const detail = buildDetail(catalog, id)
    if (detail === undefined) throw new SessionMngError('not-found', `unknown session "${id}"`, 404)
    await applyTitles([detail.row], params.signal)
    const facts = await factsFor([detail.row], {
      sizes: flagOf(params.sizes, true),
      legacy: catalog.source === 'legacy',
    })
    return {
      generatedAt: catalog.generatedAt,
      source: catalog.source,
      row: decorateRows([detail.row], facts)[0],
      capabilities: detail.capabilities,
      limits: detail.limits,
    }
  }

  /** The blank-session id lists behind the two Settings-page cleanup buttons. */
  const blanks = async (params = {}) => {
    const catalog = await catalogFor({ includeSubagents: flagOf(params.subagents), signal: params.signal })
    return { generatedAt: catalog.generatedAt, source: catalog.source, ...buildBlanks(catalog) }
  }

  // -------------------------------------------------------------------------
  // Workspace membership repair
  // -------------------------------------------------------------------------

  /**
   * Whether the Host's own session list currently returns one id. The sidebar
   * renders from that list, so an attached session is only *visible* there
   * when this is true. `undefined` means this build exposes no controller —
   * unknown, never reported as "missing".
   */
  const listedInHostList = async (id) => {
    const controller = serviceOf(ctx, 'sessionController')
    if (typeof controller?.list !== 'function') return undefined
    try {
      const value = await controller.list({})
      const items = Array.isArray(value?.items) ? value.items : []
      return items.some((item) => item?.sessionId === id)
    } catch {
      return undefined
    }
  }

  /**
   * The repair candidates: sessions whose `cwd` names a Workspace the ledger
   * no longer accounts for. Bounded by `maxBatch`; the Client turns the first
   * batch into its one-click repair and reports the rest as pending.
   */
  const misplaced = async (params = {}) => {
    const catalog = await catalogFor({ includeSubagents: flagOf(params.subagents), signal: params.signal })
    const { count, truncated, rows } = misplacedRows(catalog, config.maxBatch)
    return {
      generatedAt: catalog.generatedAt,
      source: catalog.source,
      count,
      truncated,
      rows: rows.map((row) => ({
        id: row.id,
        title: row.title,
        cwd: row.cwd,
        workspaceId: row.workspaceId,
        workspaceTitle: row.workspaceTitle,
        archived: row.archived,
        live: row.live,
        running: row.running,
        can: row.can,
      })),
    }
  }

  /**
   * Put sessions back into the Workspace ledger their `cwd` names.
   *
   * This is a ledger-only write: `attachSession` validates the stored header's
   * `cwd` against the Workspace directory and prepends the id to `sessionIds`;
   * no session log byte changes, so it is safe for live and archived sessions.
   * The registry publishes the resulting Workspace snapshot to every connected
   * client, which is why the sidebar updates without a restart.
   */
  const repair = async (sessionIds) => {
    const ids = normalizeIds(sessionIds, config.maxBatch)
    const store = registry()
    if (store === undefined) throw new SessionMngError('unsupported-host', 'workspace registry is unavailable', 501)
    const catalog = await catalogFor({ includeSubagents: true })
    const results = []
    await withLock(async () => {
      for (const id of ids) {
        try {
          const row = catalog.entries.get(id)
          if (row === undefined) throw new SessionMngError('not-found', `unknown session "${id}"`, 404)
          if (row.kind === 'subagent') {
            throw new SessionMngError(
              'session-subagent',
              `session "${id}" is a subagent and belongs to its parent session, not to a workspace`,
              409,
              { sessionId: id },
            )
          }
          const owner = findOwningWorkspace(store, id)
          if (owner !== undefined) {
            results.push({
              sessionId: id,
              ok: true,
              already: true,
              workspaceId: owner.id,
              workspaceTitle: owner.title ?? '',
            })
            continue
          }
          if (row.membership !== 'cwd' || row.workspaceId === null) {
            throw new SessionMngError(
              'no-workspace-match',
              `session "${id}" has no workspace whose directory matches its cwd`,
              409,
              { sessionId: id, cwd: row.cwd },
            )
          }
          const workspace = workspaceById(row.workspaceId)
          if (workspace === undefined) {
            throw new SessionMngError('workspace-not-found', `unknown workspace "${row.workspaceId}"`, 404)
          }
          const workspaceDir = workspacePath(store, workspace)
          const status = workspaceDir === undefined ? 'missing-dir' : await workspaceStatus(store, workspace)
          if (status !== 'ok') {
            throw new SessionMngError('workspace-missing', `workspace directory is not available: ${workspaceDir}`, 409, {
              workspaceId: workspace.id,
              path: workspaceDir,
            })
          }
          await workspace.attachSession(id)
          const after = findOwningWorkspace(store, id)
          if (after === undefined) {
            throw new SessionMngError(
              'repair-unverified',
              `the workspace ledger still does not account for "${id}" after attaching it`,
              500,
              { sessionId: id },
            )
          }
          results.push({
            sessionId: id,
            ok: true,
            workspaceId: after.id,
            workspaceTitle: after.title ?? '',
            listed: await listedInHostList(id),
          })
        } catch (error) {
          results.push({ sessionId: id, ok: false, error: resultError(error) })
        }
      }
    })
    if (results.some((item) => item.ok)) invalidateReadCaches()
    return summarize(results)
  }

  /**
   * Aggregated sizes for one workspace, the ungrouped bucket, or the store.   *
   * The aggregation walks the catalog's visible rows, exactly like `/overview`
   * and `/sessions`: hidden subagents are excluded unless `subagents=1`, rows
   * this process deleted are already filtered, and blank rows still count. That
   * keeps `total.bytes` equal to the row Σ a 0.1.x `/state` reported for the
   * same subagent switch instead of silently adding every persisted agent log.
   */
  const sizesReport = async (params = {}) => {
    const raw = typeof params.workspaceId === 'string' ? params.workspaceId.trim() : ''
    const scope = raw === '' ? 'all' : raw
    const catalog = await catalogFor({ includeSubagents: flagOf(params.subagents), signal: params.signal })
    if (scope !== 'all' && scope !== UNGROUPED && !catalog.workspaceById.has(scope)) {
      throw new SessionMngError('workspace-not-found', `unknown workspace "${scope}"`, 404)
    }
    const snapshot = await ensureSizes(params.signal)
    const buckets = new Map(
      catalog.workspaces.map((workspace) => [
        workspace.id,
        { id: workspace.id, title: workspace.title, path: workspace.path, bytes: 0, count: 0 },
      ]),
    )
    const ungrouped = { bytes: 0, count: 0 }
    let totalBytes = 0
    let totalCount = 0
    for (const row of catalog.rows) {
      const fact = snapshot.byId.get(row.id)
      const bytes = Number.isFinite(fact?.sizeBytes) ? fact.sizeBytes : 0
      const bucket = (row.workspaceId === null ? undefined : buckets.get(row.workspaceId)) ?? ungrouped
      bucket.bytes += bytes
      bucket.count += 1
      totalBytes += bytes
      totalCount += 1
    }
    const workspaces = scope === 'all' ? [...buckets.values()] : scope === UNGROUPED ? [] : [buckets.get(scope)]
    const total =
      scope === 'all'
        ? { bytes: totalBytes, count: totalCount }
        : scope === UNGROUPED
          ? { bytes: ungrouped.bytes, count: ungrouped.count }
          : { bytes: buckets.get(scope).bytes, count: buckets.get(scope).count }
    return {
      generatedAt: Date.now(),
      source: 'scan',
      workspaceId: scope,
      scannedAt: snapshot.at,
      cached: snapshot.cached === true,
      expiresAt: snapshot.at + config.sizesTtlMs,
      total,
      workspaces,
      ungrouped,
    }
  }

  return {
    state,
    preview,
    propose,
    applyTitle,
    archive,
    unarchive,
    worktrees,
    deletePreview,
    remove,
    move,
    misplaced,
    repair,
    overview,
    sessions,
    search,
    session,
    blanks,
    sizes: sizesReport,
  }
}
