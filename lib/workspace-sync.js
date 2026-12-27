/**
 * Keep the in-memory workspace registry in agreement with bytes we just moved
 * or deleted.
 *
 * Membership is derived from each session's stored header `cwd`, but the
 * registry caches headers and canonical paths at startup. After a cold move
 * the cached header still names the old cwd, so `attachSession` would reject
 * the just-moved session and the sidebar would keep filtering it out. Teaching
 * that cache the new truth first, then using the public entity mutators, keeps
 * both the ledger and the live projection correct without a restart.
 *
 * This is the one version-sensitive seam in the plugin. Every accessor is
 * feature-detected; when the shape is gone the caller refuses the operation
 * before touching bytes instead of leaving a half-moved session behind.
 *
 * @module dsh-session-mng/workspace-sync
 */

import { SessionMngError, messageOf } from './errors.js'
import { workspacePath } from './workspace-compat.js'

/** Whether the registry exposes everything a restart-free move needs. */
export function canReconcileMove(registry) {
  if (registry === undefined || registry === null) return false
  if (typeof registry.get !== 'function' || typeof registry.list !== 'function') return false
  if (typeof registry.headers?.set !== 'function') return false
  // 0.3 keeps the path index in the registry host and needs `rememberSessionPath`
  // to teach it the moved cwd. 0.4 dropped that cache: the registry indexes
  // headers only, and its environments store identifies 0.4.
  return (
    typeof registry.host?.rememberSessionPath === 'function' ||
    typeof registry.environments?.mainDirectory === 'function'
  )
}

/** Find the workspace whose ledger currently accounts for `id`. */
export function findOwningWorkspace(registry, id) {
  if (typeof registry?.list !== 'function') return undefined
  for (const workspace of registry.list() ?? []) {
    if (Array.isArray(workspace?.sessionIds) && workspace.sessionIds.includes(id)) return workspace
    if (Array.isArray(workspace?.record?.sessionIds) && workspace.record.sessionIds.includes(id)) return workspace
  }
  return undefined
}

/** Find a workspace by its canonical directory path. */
export function findWorkspaceByPath(registry, path) {
  if (typeof registry?.list !== 'function') return undefined
  return (registry.list() ?? []).find((workspace) => workspacePath(registry, workspace) === path)
}

/**
 * Point the registry cache at the moved header, then update the ledger through
 * the public entity API.
 *
 * @param {{registry: object, id: string, oldHeader: object, newHeader: object, source: object|undefined, target: object, sourcePath?: string|undefined}} input
 */
export async function reconcileMove({ registry, id, oldHeader, newHeader, source, target, sourcePath }) {
  if (!canReconcileMove(registry)) {
    throw new SessionMngError(
      'unsupported-registry',
      'this DSH version no longer exposes the workspace header cache needed for a restart-free move',
      501,
      { dsh: '0.2.1-rc.2' },
    )
  }
  const targetPath = workspacePath(registry, target)
  const moving = source !== undefined && source.id !== target.id
  // Same workspace: the ledger already accounts the session and 0.4's
  // `attachSession` is an idempotent no-op there. Only teach the header cache
  // the new truth; no entity mutation at all.
  registry.headers.set(id, newHeader)
  // 0.3 caches canonical paths in the registry host and needs the new cwd
  // written there before `attachSession` validates it. 0.4 dropped that cache
  // and validates membership by header index only.
  if (typeof registry.host?.rememberSessionPath === 'function') {
    registry.host.rememberSessionPath(id, targetPath)
  }
  try {
    registry.invalidSessionPaths?.delete?.(id)
    registry.missingSessionPaths?.delete?.(id)
  } catch {
    // Optional cache cleanup only.
  }
  if (!moving) return
  // DSH 0.4: `attachSession` rejects a session another workspace still accounts
  // (`WorkspaceSessionOwnedError`, `WORKSPACE_SESSION_OWNED`), so a move is two
  // writes in the order the host documents: detach from the source first, then
  // attach to the target. A refused attach restores the source here; a later
  // failure restores it through {@link rollbackMoveReconcile}.
  // 0.3 validates the header cwd against the target instead and has no such
  // ownership check, so its attach-then-detach order stays.
  const detachFirst = movingNeedsDetachFirst(registry)
  if (detachFirst) await source.detachSession(id)
  try {
    await target.attachSession(id)
  } catch (error) {
    // A 0.4 attach that is still refused (a concurrent attach, or the target
    // no longer holding the session) must not leave the session ungrouped:
    // put the source's ledger row back before reporting the failure.
    if (detachFirst) {
      try {
        await source.attachSession(id)
      } catch {
        // Best effort: the original failure is the one worth reporting.
      }
    }
    throw error
  }
  if (!detachFirst) await source.detachSession(id)
}

/**
 * Whether a move must detach the source before attaching the target.
 *
 * DSH 0.4 exposes the environment store (`registry.environments`) and rejects
 * an attach while another workspace accounts the session. 0.3 and bare test
 * registries keep the legacy attach-then-detach order.
 */
function movingNeedsDetachFirst(registry) {
  return typeof registry?.environments?.mainDirectory === 'function'
}

/**
 * Put the source's ledger row back after a detach-first move could not reach
 * the target. 0.4 refuses `source.attachSession` while the target accounts the
 * session, so the target is detached first (idempotent when it never attached).
 */
async function restoreSourceAccounting({ registry, id, source, target }) {
  if (source === undefined || source.id === target?.id) return
  if (typeof target?.detachSession === 'function') {
    try {
      await target.detachSession(id)
    } catch {
      // A row that cannot be removed is cleared by the next mutation; the
      // source attach below is attempted regardless.
    }
  }
  try {
    await source.attachSession(id)
  } catch {
    // The next registry mutation prunes and revalidates; do not mask the
    // original failure with a rollback failure.
  }
}

/**
 * Undo {@link reconcileMove} after a later step failed. Best effort: restoring
 * the bytes and the header cache is what makes a restart safe, even if a
 * ledger write cannot be undone here.
 */
export async function rollbackMoveReconcile({ registry, id, oldHeader, source, target, sourcePath }) {
  try {
    if (sourcePath !== undefined) registry?.headers?.set?.(id, oldHeader)
    if (sourcePath !== undefined && typeof registry?.host?.rememberSessionPath === 'function') {
      registry.host.rememberSessionPath(id, sourcePath)
    }
    registry?.invalidSessionPaths?.delete?.(id)
    registry?.missingSessionPaths?.delete?.(id)
  } catch {
    // Cache restoration is best effort; the persisted header is the truth.
  }
  try {
    if (source?.id !== target?.id) {
      // Both orderings land here: after a 0.3 attach-first move the target
      // accounts the session and must be detached before the source can take it
      // back; after a 0.4 detach-first move that failed before attaching, the
      // target detach is idempotent and the source is re-attached.
      await restoreSourceAccounting({ registry, id, source, target })
    }
  } catch {
    // The next registry mutation prunes and revalidates; do not mask the
    // original failure with a rollback failure.
  }
}

/**
 * Drop every trace of deleted sessions from the workspace registry.
 *
 * @param {{registry: object, records: {id: string, owner: object|undefined, archived: boolean}[]}} input
 * @returns {Promise<{id: string, error: string}[]>} failures
 */
export async function cleanupDeletedRegistry({ registry, records }) {
  const failures = []
  for (const record of records) {
    try {
      await registry.unarchiveSession(record.id)
    } catch (error) {
      failures.push({ id: record.id, step: 'unarchive', error: messageOf(error) })
    }
    if (record.owner !== undefined) {
      try {
        await record.owner.detachSession(record.id)
      } catch (error) {
        failures.push({ id: record.id, step: 'detach', error: messageOf(error) })
      }
    }
    try {
      registry.headers?.delete?.(record.id)
      registry.sessionPaths?.delete?.(record.id)
      registry.invalidSessionPaths?.delete?.(record.id)
      registry.missingSessionPaths?.delete?.(record.id)
    } catch {
      // Optional in-memory cache cleanup only.
    }
  }
  return failures
}

/**
 * Best-effort restoration after a staged deletion could not be completed.
 *
 * @param {{registry: object, records: {id: string, owner: object|undefined, archived: boolean}[]}} input
 */
export async function restoreDeletedRegistry({ registry, records }) {
  const failures = []
  for (const record of records) {
    if (record.owner !== undefined) {
      try {
        await record.owner.attachSession(record.id)
      } catch (error) {
        failures.push({ id: record.id, step: 'attach', error: messageOf(error) })
      }
    }
    if (record.archived) {
      try {
        await registry.archiveSession(record.id)
      } catch (error) {
        failures.push({ id: record.id, step: 'archive', error: messageOf(error) })
      }
    }
  }
  return failures
}
