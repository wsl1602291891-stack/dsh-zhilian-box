/**
 * Self-update for a DSH plugin, Host half. Shared by dsh-zhilian-api and
 * dsh-zhilian-box (each ships its own copy; keep them identical).
 *
 * - `check()` reads the site's version manifest once a day and reports whether a
 *   newer version is available.
 * - `update()` asks the DSH plugin manager to install the newer build, the same
 *   way the Plugins page does, and returns what the manager reported.
 *
 * Only HTTPS hosts are ever contacted and only the plugin's own package name is
 * ever installed.
 */

/** Where the version manifest lives. */
const MANIFEST_HOSTS = ['https://si.zlink.win', 'https://si.888425.xyz']
const MANIFEST_PATH = '/dsh/versions.json'
/** Version numbers only; a manifest entry without one is ignored. */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** Compare two version strings; 1 when `a` is newer than `b`. */
function newer(a, b) {
  const pa = String(a).split('-')[0].split('.').map(Number)
  const pb = String(b).split('-')[0].split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1
  }
  const ra = String(a).includes('-') ? String(a).split('-')[1] : ''
  const rb = String(b).includes('-') ? String(b).split('-')[1] : ''
  if (ra === rb) return 0
  // A release outranks any pre-release of the same number.
  if (ra === '') return 1
  if (rb === '') return -1
  return ra > rb ? 1 : -1
}

/** Read the manifest, trying each host in turn. */
async function readManifest(timeoutMs = 12000) {
  let lastError
  for (const host of MANIFEST_HOSTS) {
    try {
      const response = await fetch(`${host}${MANIFEST_PATH}`, {
        cache: 'no-store',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status}`)
        continue
      }
      const body = await response.json()
      if (body === null || typeof body !== 'object') throw new Error('invalid manifest')
      return body
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new Error('manifest unreachable')
}

/**
 * Create the updater for one plugin.
 * @param name - The plugin's package name.
 * @param installedVersion - The version currently running.
 */
export function createUpdater(name, installedVersion) {
  let cache = { at: 0, latest: null, error: '' }

  /** Fetch the manifest when the cached copy is older than a day. */
  async function check(force = false) {
    // The daily timer keeps the cache warm; a page that is opened later still
    // gets a fresh answer at most once an hour, so a release published during
    // the day is not hidden until tomorrow.
    const maxAgeMs = force ? 0 : 60 * 60 * 1000
    if (Date.now() - cache.at < maxAgeMs) return { ...cache, cached: true }
    try {
      const manifest = await readManifest()
      const entry = manifest.plugins?.[name]
      const latest = entry && SEMVER.test(String(entry.version)) ? String(entry.version) : null
      cache = { at: Date.now(), latest, error: latest === null ? 'no entry for this plugin' : '' }
    } catch (error) {
      // Keep the previous answer on a transient failure; mark the attempt so
      // the next call does not hammer a dead host.
      cache = { ...cache, at: Date.now(), error: String(error?.message ?? error) }
    }
    return { ...cache, cached: false }
  }

  /** Whether an update is on offer. */
  function available() {
    return cache.latest !== null && newer(cache.latest, installedVersion) > 0
  }

  /**
   * Install the offered version through the DSH plugin manager, the same way
   * the official Plugins page and the market update a plugin: the manager
   * refuses to install over an existing dependency, so the installed copy is
   * removed first and the new build is put in its place. If the install does
   * not succeed, the previous build is reinstalled.
   * @param manager - The DSH plugin manager service.
   * @returns The outcome, or the reason it was refused.
   */
  async function update(manager) {
    if (!available()) return { ok: false, error: 'no update available' }
    if (manager === undefined || typeof manager.installBundle !== 'function') {
      return { ok: false, error: 'plugin manager unavailable' }
    }
    const version = cache.latest
    const spec = `https://github.com/wsl1602291891-stack/${name}/releases/download/v${version}/${name}-${version}.tgz`
    const options = { requestId: `zhilian-update-${Date.now()}`, expected: { name, version } }

    // Learn how this copy was installed so it can be put back.
    let installed
    try {
      installed = (await manager.listBundles()).find((bundle) => bundle.name === name)
    } catch {
      installed = undefined
    }
    const previous = installed?.source
    // A copy the manager does not list, or one it will not remove (linked from a
    // folder, or required by the manager itself), cannot be updated this way.
    // A folder link is never removable, whatever the host reports for it.
    const linked = typeof installed?.source === 'string' && installed.source.startsWith('link:')
    if (installed === undefined || typeof previous !== 'string' || installed.removable !== true || linked) {
      return {
        ok: false,
        code: 'not-removable',
        error: installed?.source !== undefined && installed.source.startsWith('link:')
          ? '这个插件是从本地目录安装的，请在插件页手动更新'
          : 'DSH 不允许自动替换这个插件，请在「设置 → 插件」里手动更新'
      }
    }

    /** A failed or cancelled manager result as an outcome, or null when it succeeded. */
    const outcome = (result) => {
      if (result?.application !== 'failed' && result?.application !== 'cancelled') return null
      const error = result?.error
      const detail = typeof error?.diagnostic === 'string' && error.diagnostic !== ''
        ? error.diagnostic
        : typeof error?.message === 'string' && error.message !== ''
          ? error.message
          : error?.code ?? 'install failed'
      return { ok: false, error: detail, code: error?.code }
    }

    let result
    try {
      result = await manager.installBundle(spec, options)
      const direct = outcome(result)
      if (direct === null) return { ok: true, version, application: result?.application ?? 'applied' }
      // Without a refusal code the install simply failed; nothing is removed.
      if (direct.code !== 'already-installed') return direct

      result = await manager.removeBundle(name)
      const removed = outcome(result)
      if (removed !== null) return removed

      result = await manager.installBundle(spec, options)
      const installed2 = outcome(result)
      if (installed2 === null) return { ok: true, version, application: result?.application ?? 'applied' }

      // The new build did not go in; put the previous one back.
      try {
        await manager.installBundle(previous, {})
      } catch {
        /* reported below through the install failure */
      }
      return installed2
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error), code: error?.code }
    }
  }

  return { check, available, update, version: installedVersion, hosts: MANIFEST_HOSTS }
}

export { newer }
