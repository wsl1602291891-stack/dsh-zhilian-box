/**
 * Offline tests for updater.js (shared by dsh-zhilian-api and dsh-zhilian-box).
 *
 * node --test updater.test.js
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createUpdater, newer } from './updater.js'

/** Serve one canned manifest per host; records which hosts were asked. */
function stubManifest(t, { perHost = {}, fail = new Set(), slow = new Set() }) {
  const asked = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const host = new URL(url).host
    asked.push(host)
    if (fail.has(host)) throw new TypeError('fetch failed')
    if (slow.has(host)) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      throw new TypeError('fetch failed')
    }
    const body = perHost[host]
    if (body === undefined) return new Response('not found', { status: 404 })
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  return asked
}

const PLUGIN = 'dsh-zhilian-box'
const entry = (version, extra = {}) => ({ plugins: { [PLUGIN]: { version, ...extra } } })

test('version comparison', () => {
  assert.equal(newer('1.3.0', '1.2.0'), 1)
  assert.equal(newer('1.2.0', '1.3.0'), -1)
  assert.equal(newer('1.2.0', '1.2.0'), 0)
  assert.equal(newer('1.10.0', '1.9.0'), 1)
  assert.equal(newer('1.2.10', '1.2.9'), 1)
  assert.equal(newer('1.3.0', '1.3.0-rc.1'), 1)
  assert.equal(newer('1.3.0-rc.1', '1.3.0'), -1)
})

test('reports an available update when the manifest is newer', async (t) => {
  const asked = stubManifest(t, { perHost: { 'si.zlink.win': entry('1.3.0') } })
  const updater = createUpdater(PLUGIN, '1.2.0')
  const result = await updater.check()
  assert.equal(result.latest, '1.3.0')
  assert.equal(updater.available(), true)
  assert.deepEqual(asked, ['si.zlink.win'])
})

test('no update when the installed version is the newest', async (t) => {
  stubManifest(t, { perHost: { 'si.zlink.win': entry('1.2.0') } })
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check()
  assert.equal(updater.available(), false)
})

test('a malformed version is ignored rather than offered', async (t) => {
  stubManifest(t, { perHost: { 'si.zlink.win': entry('latest') } })
  const updater = createUpdater(PLUGIN, '1.2.0')
  const result = await updater.check()
  assert.equal(result.latest, null)
  assert.equal(updater.available(), false)
  assert.match(result.error, /no entry/)
})

test('falls back to the previous host when the new one cannot be reached', async (t) => {
  const asked = stubManifest(t, { fail: new Set(['si.zlink.win']), perHost: { 'si.888425.xyz': entry('1.3.0') } })
  const updater = createUpdater(PLUGIN, '1.2.0')
  const result = await updater.check(true)
  assert.equal(result.latest, '1.3.0')
  assert.equal(asked[0], 'si.zlink.win')
  assert.equal(asked[1], 'si.888425.xyz')
})

test('an unreachable manifest keeps the previous answer', async (t) => {
  const asked = stubManifest(t, { perHost: { 'si.zlink.win': entry('1.3.0') } })
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check(true)
  globalThis.fetch = async () => { throw new TypeError('offline') }
  const again = await updater.check(true)
  assert.equal(again.latest, '1.3.0', 'the earlier answer survives a failed refresh')
  assert.match(again.error, /offline/)
  assert.ok(asked.length >= 1)
})

test('the manifest is not re-read within the hour unless forced', async (t) => {
  const asked = stubManifest(t, { perHost: { 'si.zlink.win': entry('1.3.0') } })
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check()
  await updater.check()
  await updater.check()
  assert.equal(asked.length, 1)
  await updater.check(true)
  assert.equal(asked.length, 2)
})

/** A plugin manager whose installed copy comes from `source`. */
function fakeManager(source, { refuseFirst = false, refuseRemove = false, failInstall = false } = {}) {
  const calls = []
  let installed = true
  const bundle = () => ({ name: PLUGIN, installed, removable: true, source })
  const fail = (code) => ({ application: 'failed', error: { code } })
  return {
    calls,
    listBundles: async () => (installed ? [bundle()] : []),
    installBundle: async (spec, options) => {
      calls.push({ op: 'install', spec, options })
      if (refuseFirst && spec.includes('releases/download') && calls.filter((c) => c.op === 'install' && c.spec === spec).length === 1) return fail('already-installed')
      if (failInstall && spec.includes('releases/download')) return fail('operation-error')
      installed = true
      return { application: 'restart-required', changed: true }
    },
    removeBundle: async (name) => {
      calls.push({ op: 'remove', name })
      if (refuseRemove) return fail('stop-profile')
      installed = false
      return { application: 'restart-required', changed: true }
    }
  }
}

test('update installs the offered version through the plugin manager', async (t) => {
  stubManifest(t, { perHost: { 'si.zlink.win': entry('1.3.0') } })
  const manager = fakeManager('github:wsl1602291891-stack/dsh-zhilian-box')
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check()
  const result = await updater.update(manager)
  assert.equal(result.ok, true)
  assert.equal(result.version, '1.3.0')
  assert.equal(result.application, 'restart-required')
  const installs = manager.calls.filter((c) => c.op === 'install')
  assert.equal(installs.length, 1)
  assert.match(installs[0].spec, /^https:\/\/github\.com\/wsl1602291891-stack\/dsh-zhilian-box\/releases\/download\/v1\.3\.0\/dsh-zhilian-box-1.3.0\.tgz$/)
  assert.deepEqual(installs[0].options.expected, { name: PLUGIN, version: '1.3.0' })
  assert.match(installs[0].options.requestId, /^zhilian-update-\d+$/)
})

test('a refused install over the existing copy removes it first, then installs', async (t) => {
  stubManifest(t, { perHost: { 'si.zlink.win': entry('1.3.0') } })
  const manager = fakeManager('https://codeload.github.com/wsl1602291891-stack/dsh-zhilian-box/tar.gz/a8aa817', { refuseFirst: true })
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check()
  const result = await updater.update(manager)
  assert.equal(result.ok, true)
  assert.deepEqual(manager.calls.map((c) => c.op), ['install', 'remove', 'install'])
  assert.ok(manager.calls[2].spec.endsWith('dsh-zhilian-box-1.3.0.tgz'))
})

test('a failed install puts the previous build back', async (t) => {
  stubManifest(t, { perHost: { 'si.zlink.win': entry('1.3.0') } })
  const previous = 'https://codeload.github.com/wsl1602291891-stack/dsh-zhilian-box/tar.gz/a8aa817'
  const manager = fakeManager(previous, { refuseFirst: true, failInstall: true })
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check()
  const result = await updater.update(manager)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'operation-error')
  const ops = manager.calls.map((c) => c.op === 'install' ? `install ${c.spec}` : 'remove')
  assert.deepEqual(ops, [
    `install https://github.com/wsl1602291891-stack/dsh-zhilian-box/releases/download/v1.3.0/dsh-zhilian-box-1.3.0.tgz`,
    'remove',
    `install https://github.com/wsl1602291891-stack/dsh-zhilian-box/releases/download/v1.3.0/dsh-zhilian-box-1.3.0.tgz`,
    `install ${previous}`
  ])
})

test('a copy the manager will not remove is left alone', async (t) => {
  stubManifest(t, { perHost: { 'si.zlink.win': entry('1.3.0') } })
  let touched = 0
  const manager = {
    listBundles: async () => [{ name: PLUGIN, installed: true, removable: false, source: 'link:C:/x/dsh-zhilian-box' }],
    installBundle: async () => { touched += 1; return { application: 'applied' } },
    removeBundle: async () => { touched += 1; return { application: 'applied' } }
  }
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check()
  const result = await updater.update(manager)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-removable')
  assert.equal(touched, 0)
})

test('a removal the manager refuses is reported and nothing is installed', async (t) => {
  stubManifest(t, { perHost: { 'si.zlink.win': entry('1.3.0') } })
  const manager = fakeManager('github:x/y', { refuseFirst: true, refuseRemove: true })
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check()
  const result = await updater.update(manager)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'stop-profile')
  assert.equal(manager.calls.filter((c) => c.op === 'install').length, 1)
})

test('update refuses when nothing is on offer', async (t) => {
  stubManifest(t, { perHost: { 'si.zlink.win': entry('1.2.0') } })
  let called = 0
  const manager = { installBundle: async () => { called += 1; return { application: 'applied' } } }
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check()
  const result = await updater.update(manager)
  assert.equal(result.ok, false)
  assert.equal(called, 0)
})

test('a failed install is reported with the manager reason', async (t) => {
  stubManifest(t, { perHost: { 'si.zlink.win': entry('1.3.0') } })
  // The first install already fails outright, so no removal is attempted.
  const manager = fakeManager('github:x/y', { failInstall: true })
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check()
  const result = await updater.update(manager)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'operation-error')
  assert.equal(manager.calls.some((c) => c.op === 'remove'), false)
})

test('a missing plugin manager is reported, not thrown', async (t) => {
  stubManifest(t, { perHost: { 'si.zlink.win': entry('1.3.0') } })
  const updater = createUpdater(PLUGIN, '1.2.0')
  await updater.check()
  const result = await updater.update(undefined)
  assert.equal(result.ok, false)
  assert.match(result.error, /manager unavailable/)
})
