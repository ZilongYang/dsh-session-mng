/**
 * Version bridge for the Workspace entity fields the plugin reads.
 *
 * DSH 0.3 exposes a Workspace as `{ path, status() }`. DSH 0.4 removed both:
 * a workspace now owns a default environment (`defaultEnvironmentId`) whose
 * main directory (`registry.environments.mainDirectory(id)`) is the path, and
 * directory availability is a check of the environment's resources
 * (`registry.environments.unavailable(resources)`).
 *
 * Every accessor here detects the host shape per call — the environment store
 * exists only on 0.4 — and falls back to the 0.3 fields. That keeps one build
 * working on both host lines without a version check anywhere else.
 *
 * @module dsh-session-mng/workspace-compat
 */

/** The host's environment store, or undefined on 0.3 / a bare test registry. */
function environmentStore(registry) {
  const environments = registry?.environments
  if (environments === null || typeof environments !== 'object') return undefined
  if (typeof environments.mainDirectory !== 'function') return undefined
  return environments
}

/**
 * Resolve the main directory path of one workspace.
 *
 * 0.4: `environments.mainDirectory(defaultEnvironmentId)` (synchronous).
 * 0.3 / bare registries: the legacy `workspace.path`.
 * Returns undefined only when neither source yields a string.
 *
 * @param {object|undefined} registry - workspace registry service.
 * @param {object|undefined} workspace - workspace entity.
 * @returns {string|undefined}
 */
export function workspacePath(registry, workspace) {
  if (workspace === null || workspace === undefined) return undefined
  const environments = environmentStore(registry)
  if (environments !== undefined) {
    const environmentId = workspace.defaultEnvironmentId
    if (typeof environmentId === 'string' && environmentId !== '') {
      try {
        const main = environments.mainDirectory(environmentId)
        if (typeof main === 'string') return main
      } catch {
        // An unknown environment (a record mid-migration) must not crash callers.
      }
    }
    // A 0.4 workspace has no `.path`, so a failed environment read leaves this
    // undefined instead of guessing; fixtures that mix both shapes still resolve.
  }
  return typeof workspace.path === 'string' ? workspace.path : undefined
}

/**
 * Live availability of one workspace's directory, in the 0.3 vocabulary
 * (`'ok' | 'missing-dir'`, plus `'unknown'` when no source answered).
 *
 * 0.4: ask `environments.unavailable()` about the default environment's
 * resources; an empty result means every resource resolves to a directory.
 * 0.3 / bare registries: await the legacy `workspace.status()`.
 *
 * @param {object|undefined} registry - workspace registry service.
 * @param {object|undefined} workspace - workspace entity.
 * @returns {Promise<'ok'|'missing-dir'|'unknown'>}
 */
export async function workspaceStatus(registry, workspace) {
  const environments = environmentStore(registry)
  if (environments !== undefined) {
    const environmentId = workspace?.defaultEnvironmentId
    if (typeof environmentId === 'string' && environmentId !== '') {
      try {
        const environment = environments.require(environmentId)
        const resources = Array.isArray(environment?.resources) ? environment.resources : []
        if (resources.length === 0) return 'missing-dir'
        if (typeof environments.unavailable !== 'function') return 'unknown'
        const unavailable = await environments.unavailable(resources)
        return Array.isArray(unavailable) && unavailable.length === 0 ? 'ok' : 'missing-dir'
      } catch {
        // An unknown environment or a failed stat check is reported as missing
        // exactly like a 0.3 `status()` rejection was.
        return 'missing-dir'
      }
    }
  }
  if (typeof workspace?.status === 'function') {
    try {
      return await workspace.status()
    } catch {
      return 'missing-dir'
    }
  }
  return 'unknown'
}
