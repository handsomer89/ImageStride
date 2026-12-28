import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createPackage } from '@electron/asar'
import { assetName, manifestName, newer, publicPem, targetFor, verifyManifest } from '../../desktop/update-manifest.cjs'
import { detectKind, packageKind, quarantine, updateService } from '../../desktop/updates.cjs'
import { prepareAssets } from '../../scripts/update-assets.cjs'
import pkg from '../../package.json' with { type: 'json' }

const origin = 'https://github.com/handsomer89/ImageStride/releases'
const latest = 'https://api.github.com/repos/handsomer89/ImageStride/releases/latest'
const current = '1.9.0'
const version = '1.10.0'
const url = (name: string) => origin + '/download/v' + version + '/' + name
const synthetic = { setup: Buffer.from('test EXE'), portable: Buffer.from('test ZIP') }
const downloads = { ...synthetic, appimage: Buffer.from('test AppImage'), dmg: Buffer.from('test DMG') }
const platforms = [
  { id: 'linux-x64', platform: 'linux', arch: 'x64', kind: 'appimage', suffix: 'linux-x64.AppImage' },
  { id: 'mac-arm64', platform: 'darwin', arch: 'arm64', kind: 'dmg', suffix: 'mac-arm64.dmg' },
] as const
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')

async function temporary(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'imagestride-updates-'))
  t.after(() => rm(folder, { force: true, recursive: true }))
  return folder
}

function signed(edition = 'setup') {
  const target = targetFor(edition)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const key = publicKey.export({ type: 'spki', format: 'pem' })
  const files = target.kinds.map((kind: keyof typeof downloads) => {
    const bytes = downloads[kind]
    return { kind, name: assetName(version, kind), size: bytes.length, sha256: sha(bytes) }
  })
  const manifest = {
    format: 'ImageStrideUpdate/1',
    version,
    platform: target.platform,
    arch: target.arch,
    notes: '已签名',
    files,
  }
  const raw = Buffer.from(JSON.stringify(manifest))
  const signature = sign(null, raw, privateKey)
  return { manifest, key, privateKey, raw, signature }
}

async function fixture(t: TestContext, kind = 'setup', trust = true) {
  const folder = await temporary(t)
  const edition = kind === 'manual' ? 'portable' : kind
  const { manifestName } = targetFor(edition)
  const { key, raw, signature } = signed(edition)
  const objects = new Map<string, Buffer>([
    [manifestName, raw],
    [manifestName + '.sig', signature],
  ])
  for (const [type, payload] of Object.entries(downloads)) objects.set(assetName(version, type), payload)
  const release = {
    tag_name: 'v' + version,
    html_url: origin + '/tag/v' + version,
    draft: false,
    prerelease: false,
    body: '<img src="untrusted">',
    assets: [...objects].map(([name, data]) => ({
      name,
      state: 'uploaded',
      size: data.length,
      browser_download_url: url(name),
    })),
  }
  const requests: string[] = []
  const launches: string[] = []
  const failures = { launch: false, portable: true, quarantine: false }
  const quarantineSteps: boolean[] = []
  const swaps: string[] = []
  const revealed: string[] = []
  const browser: string[] = []
  const phases: string[] = []
  const received: number[] = []
  const overrides = new Map<string, (signal: AbortSignal) => Response | Promise<Response>>()
  const service = updateService({
    current,
    kind,
    key: trust ? key : null,
    folder,
    quarantineDmg: (file: string, create: boolean) => quarantine(file, create,
      async (tool: string, args: string[]) => {
        assert.equal(tool, '/usr/bin/xattr')
        assert.equal(args.at(-1), file)
        assert.ok(file.endsWith(create ? '.dmg.part' : '.dmg'))
        assert.ok(args.includes('com.apple.quarantine'))
        if (args.includes('-w')) {
          assert.equal(create, true)
          quarantineSteps.push(true)
          assert.match(args.at(-2)!, /^0081;[a-f0-9]+;ImageStride;[a-f0-9-]{36}$/)
        } else {
          assert.ok(args.includes('-p'))
          quarantineSteps.push(false)
          return { stdout: failures.quarantine ? '' : '0081;ffff;ImageStride;' + '0'.repeat(36) }
        }
      }),
    shell: {
      showItemInFolder: (path: string) => revealed.push(path),
      openExternal: (href: string) => browser.push(href),
    },
    async request(href: string, options: RequestInit) {
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'manual')
      assert.equal(options.method, 'GET')
      assert.ok(options.signal)
      requests.push(href)
      const override = overrides.get(href)
      if (override) return override(options.signal)
      if (href === latest) return Response.json(release)
      const name = [...objects.keys()].find((id) => url(id) === href)
      assert.ok(name)
      return new Response(objects.get(name))
    },
    replacePortable(path: string, file: { kind: string }, target: string) {
      assert.equal(file.kind, 'portable')
      assert.equal(target, version)
      if (failures.portable) throw Error('mixed folder')
      swaps.push(path)
    },
    launch(path: string) {
      if (failures.launch) throw Error('denied')
      launches.push(path)
    },
    emit(state: { phase: string; received?: number }) {
      phases.push(state.phase)
      if (state.phase === 'downloading') received.push(state.received!)
      assert.ok(!JSON.stringify(state).includes(folder))
    },
  })
  const destination = async () => join(folder, (await readdir(folder))[0], assetName(version, kind))
  return {
    service,
    folder,
    failures,
    swaps,
    release,
    requests,
    launches,
    revealed,
    browser,
    phases,
    quarantineSteps,
    received,
    overrides,
    destination,
  }
}

test('仅接受正式三段版本，逐段比大小，拒绝同版、回退、预发布和路径', () => {
  assert.equal(newer('1.10.0', '1.9.99'), true)
  assert.equal(newer('1.0.10', '1.0.9'), true)
  assert.equal(newer('1.0.1', '1.1.0'), false)
  assert.equal(newer('1.0.1', '1.0.1'), false)
  for (const tag of ['1.2.3-beta', '01.2.3', '1.2.3+build', '1.2', '1.2.65536', '../2.0.0', 'v1.0.0'])
    assert.throws(() => newer(tag, current))
  assert.throws(() => assetName(version, '../setup'))
})

test('签名固定产品、版本、平台、类型、文件名、长度和摘要，不能替换密钥或篡改正文', () => {
  const { manifest, key, privateKey, raw, signature } = signed()
  const validate = (bytes: Buffer, sig: Buffer) => verifyManifest(bytes, sig, key, version)
  assert.deepEqual(validate(raw, signature), manifest)
  assert.throws(() => validate(Buffer.concat([raw, Buffer.from('\n')]), signature), /signature/)
  assert.throws(() => verifyManifest(raw, signature, signed().key, version), /signature/)
  assert.throws(() => publicPem(privateKey.export({ type: 'pkcs8', format: 'pem' })), /signature/)
  assert.throws(() =>
    publicPem(generateKeyPairSync('ed448').publicKey.export({ type: 'spki', format: 'pem' })),
  )
  for (const change of [
    { version: current },
    { format: 'other' },
    { arch: 'arm64' },
    { platform: 'linux' },
    { notes: '' },
    ...[
      { kind: 'portable' },
      { name: '../setup.exe' },
      { size: 0 },
      { size: 2 ** 31 + 1 },
      { sha256: 'bad' },
    ].map((delta) => ({ files: [{ ...manifest.files[0], ...delta }, manifest.files[1]] })),
  ]) {
    const bytes = Buffer.from(JSON.stringify({ ...manifest, ...change }))
    assert.throws(() => validate(bytes, sign(null, bytes, privateKey)), /invalid/)
  }
})

test('安装版只在显式请求时下载和执行，使用已签名日志，重新检查会清除旧提示', async (t) => {
  const { service, requests, launches, phases, received, release, overrides } = await fixture(t)
  assert.equal(service.snapshot().phase, 'idle')
  assert.equal(await service.install(), false)
  assert.deepEqual(requests, [])
  const available = await service.check()
  assert.equal(available.phase, 'available')
  assert.equal(available.version, version)
  assert.equal(available.notes, '已签名')
  assert.equal(available.verified, true)
  assert.deepEqual(requests, [latest, url(manifestName), url(manifestName + '.sig')])
  assert.equal((await service.download()).phase, 'ready')
  assert.ok(requests.at(-1)?.endsWith('-setup.exe'))
  assert.deepEqual(phases, ['checking', 'available', 'downloading', 'downloading', 'ready'])
  assert.deepEqual(received, [0, synthetic.setup.length])
  assert.deepEqual(launches, [])
  assert.equal((await service.reveal()).phase, 'ready')
  for (const v of [current, '0.9.9']) {
    release.tag_name = 'v' + v
    release.html_url = origin + '/tag/v' + v
    assert.deepEqual(await service.check(), { phase: 'current', current, kind: 'setup' })
    assert.equal(await service.install(), false)
  }
  release.tag_name = 'v' + version
  release.html_url = origin + '/tag/v' + version
  await service.check()
  overrides.set(latest, () => {
    throw Error('offline')
  })
  assert.deepEqual(await service.check(), { phase: 'error', current, kind: 'setup', error: 'network' })
  overrides.clear()
  await service.check()
  await service.download()
  assert.equal(await service.install(), true)
  assert.equal(await service.install(), false)
  assert.equal(launches.length, 1)
  assert.deepEqual(await readFile(launches[0]), synthetic.setup)
})

test('校验下载字节并在保存之后复核本地文件，损坏拦截后可重新下载', async (t) => {
  const { service, overrides, folder, launches, destination } = await fixture(t)
  await service.check()
  const href = url(assetName(version, 'setup'))
  for (const data of ['test ZIP', 'truncated', 'test']) {
    overrides.set(href, () => new Response(data))
    assert.equal((await service.download()).error, 'integrity')
    assert.deepEqual(await readdir(folder), [])
    assert.equal(await service.install(), false)
  }
  overrides.clear()
  assert.equal((await service.download()).phase, 'ready')
  await writeFile(await destination(), 'tampered')
  assert.equal(await service.install(), false)
  assert.equal(service.snapshot().error, 'integrity')
  assert.deepEqual(launches, [])
  assert.equal((await service.download()).phase, 'ready')
  assert.equal(await service.install(), true)
})

test('下载中断或安装向导启动失败时保留重试，只有成功启动才允许退出', async (t) => {
  const { service, overrides, folder, launches, failures } = await fixture(t)
  const href = url(assetName(version, 'setup'))
  await service.check()
  overrides.set(
    href,
    () =>
      new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(synthetic.setup.subarray(0, 2))
          },
          pull(stream) {
            stream.error(Error('connection lost'))
          },
        }),
      ),
  )
  assert.equal((await service.download()).error, 'network')
  assert.deepEqual(await readdir(folder), [])
  overrides.clear()
  assert.equal((await service.download()).phase, 'ready')
  failures.launch = true
  assert.equal(await service.install(), false)
  assert.equal(service.snapshot().error, 'launch')
  assert.deepEqual(launches, [])
  failures.launch = false
  assert.equal((await service.download()).phase, 'ready')
  const first = service.install()
  assert.equal(await service.install(), false)
  assert.equal(await first, true)
  assert.equal(launches.length, 1)
})

test('免安装版只取 ZIP，独立更新失败可以定位文件并重试。仅接受官方资产 CDN', async (t) => {
  const { service, overrides, launches, revealed, requests, destination, swaps, failures } = await fixture(
    t,
    'portable',
  )
  const href = url(assetName(version, 'portable'))
  const cdn = 'https://release-assets.githubusercontent.com/fixture'
  await service.check()
  for (const bad of [
    'http://github.com/other',
    'blob:https://objects.githubusercontent.com/test',
    'https://release-assets.githubusercontent.com.bad/foo',
    'https://user:pass@objects.githubusercontent.com/a',
    'https://127.0.0.1/',
  ]) {
    overrides.set(href, () => Response.redirect(bad))
    assert.equal((await service.download()).error, 'invalid')
    assert.ok(!requests.includes(bad))
  }
  overrides.set(href, () => Response.redirect(cdn))
  overrides.set(cdn, () => new Response(synthetic.portable))
  assert.equal((await service.download()).phase, 'ready')
  assert.ok(!requests.some((request) => request.endsWith('.exe')))
  assert.equal(await service.install(), false)
  assert.deepEqual(launches, [])
  await service.reveal()
  assert.deepEqual(revealed, [await destination()])
  assert.deepEqual(await readFile(revealed[0]), synthetic.portable)
  assert.equal(service.snapshot().phase, 'ready')
  assert.equal(service.snapshot().error, 'portable')
  failures.portable = false
  assert.equal(await service.install(), true)
  assert.deepEqual(swaps, [await destination()])
  assert.deepEqual(launches, [])
})

test('未内置公钥和未知包类型只能查看正式发行页，不能下载或执行', async (t) => {
  for (const kind of ['setup', 'portable', 'appimage', 'dmg', 'manual']) {
    const { service, requests, launches, browser } = await fixture(t, kind, kind === 'manual')
    const checked = await service.check()
    assert.equal(checked.verified, false)
    assert.equal(checked.version, version)
    assert.equal((await service.download()).phase, 'available')
    assert.equal(await service.install(), false)
    await service.openReleases()
    assert.deepEqual(requests, [latest])
    assert.deepEqual(launches, [])
    assert.deepEqual(browser, [origin])
  }
})

test('网络错误、非正式发布、越权地址、缺签或坏签均不产生提示或可下载项', async (t) => {
  const { service, release, overrides, requests } = await fixture(t)
  for (const patch of [
    { draft: true },
    { prerelease: true },
    { tag_name: 'v1.10.0-beta' },
    { html_url: origin },
    { assets: release.assets.map((asset) => ({ ...asset, browser_download_url: 'https://example.com/x' })) },
  ]) {
    overrides.set(latest, () => Response.json({ ...release, ...patch }))
    assert.equal((await service.check()).error, 'invalid')
    assert.equal(service.snapshot().version, undefined)
  }
  overrides.set(latest, () => Response.redirect('https://github.com/example'))
  assert.equal((await service.check()).error, 'invalid')
  overrides.set(latest, () => new Response('', { status: 403 }))
  assert.equal((await service.check()).error, 'network')
  overrides.set(latest, () => Response.json({ ...release, assets: release.assets.slice(2) }))
  assert.equal((await service.check()).error, 'signature')
  overrides.clear()
  overrides.set(url(manifestName + '.sig'), () => new Response(Buffer.alloc(64)))
  assert.equal((await service.check()).error, 'signature')
  assert.equal(service.snapshot().version, undefined)
  await service.download()
  assert.equal(await service.install(), false)
  assert.ok(!requests.some((href) => href.endsWith('.exe')))
})

test('取消检查和下载会复位、删除临时文件并可重试，重复请求不会并发', async (t) => {
  const { service, overrides, folder, requests } = await fixture(t)
  for (const href of [latest, url(assetName(version, 'setup'))]) {
    let begin!: () => void
    const started = new Promise<void>((resolve) => {
      begin = resolve
    })
    overrides.set(
      href,
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          begin()
        }),
    )
    const checking = href === latest
    const pending = checking ? service.check() : service.download()
    await started
    const count = requests.length
    await service.check()
    await service.download()
    assert.equal(requests.length, count)
    const result = await service.cancel()
    assert.deepEqual(await pending, result)
    assert.equal(result.phase, checking ? 'idle' : 'available')
    assert.deepEqual(await readdir(folder), [])
    overrides.clear()
    if (checking) assert.equal((await service.check()).phase, 'available')
    else assert.equal((await service.download()).phase, 'ready')
  }
})

test('打包标记、卸载程序和实际目录一致才允许安装，冲突或搬动后降级', async (t) => {
  const dir = await temporary(t)
  const resources = join(dir, 'resources')
  await mkdir(resources)
  const marker = join(resources, 'ImageStride-edition')
  assert.equal(packageKind(resources), 'manual')
  await writeFile(marker, 'portable', 'utf16le')
  assert.equal(packageKind(resources), 'portable')
  await writeFile(join(dir, 'Uninstall ImageStride.exe'), 'synthetic')
  assert.equal(packageKind(resources), 'manual')
  await writeFile(marker, 'manual', 'utf16le')
  assert.equal(packageKind(resources), 'manual')
  await writeFile(marker, dir, 'utf16le')
  assert.equal(packageKind(resources), 'setup')
  await writeFile(marker, dir + '-copy', 'utf16le')
  assert.equal(packageKind(resources), 'manual')
})

test('离线命令生成加密临时密钥，构建时仅注入公钥，签发、核对和检测文件变动', async (t) => {
  const dir = await temporary(t)
  const keys = join(dir, 'keys')
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const input = randomBytes(30).toString('base64')
  const run = (...args: string[]) =>
    execFileSync(process.execPath, ['scripts/sign-release.cjs', ...args], { cwd: root, input, stdio: 'pipe' })
  run('generate', keys)
  assert.throws(() => run('generate', keys))
  const publicName = 'ImageStride-update-public.pem'
  const key = join(keys, publicName)
  const privateFile = join(keys, 'ImageStride-update-private.pem')
  assert.match(await readFile(privateFile, 'utf8'), /BEGIN ENCRYPTED PRIVATE KEY/)
  const config = (file: string) =>
    execFileSync(
      process.execPath,
      ['-e', "process.stdout.write(JSON.stringify(require('./electron-builder.cjs').extraMetadata))"],
      {
        cwd: root,
        env: { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: dir, IMAGESTRIDE_UPDATE_PUBLIC_KEY: file },
        encoding: 'utf8',
        stdio: 'pipe',
      },
    )
  const publicKey = await readFile(key, 'utf8')
  assert.equal(JSON.parse(config(key)).imageStrideUpdateKey, publicKey)
  assert.equal(JSON.parse(config('')).imageStrideUpdateKey, null)
  assert.throws(() => config(privateFile))
  const notes = join(dir, 'notes.txt')
  await writeFile(notes, '临时测试版本')
  const sums = []
  for (const [kind, data] of Object.entries(synthetic)) {
    const name = assetName(pkg.version, kind)
    await writeFile(join(dir, name), data)
    sums.push(sha(data) + '  ' + name)
  }
  await writeFile(join(dir, 'SHA256SUMS.txt'), sums.join('\n') + '\n')
  await writeFile(join(dir, publicName), signed().key)
  assert.throws(() => run('sign', keys, notes, dir))
  await writeFile(join(dir, publicName), publicKey)
  run('sign', keys, notes, dir)
  run('verify', key, dir)
  await writeFile(join(dir, assetName(pkg.version, 'portable')), 'tampered')
  assert.throws(() => run('verify', key, dir))
  // All targets can share one staging directory and one offline trust anchor.
  // Test real ASAR metadata and CLI signing without producing a runnable app.
  const app = join(dir, 'app')
  await mkdir(app)
  for (const { id, kind, suffix } of platforms) {
    const archive = join(dir, id + '.asar')
    const name = 'ImageStride-' + pkg.version + '-' + suffix
    await writeFile(join(app, 'package.json'), JSON.stringify({
      version: pkg.version, imageStrideUpdateKey: publicKey, imageStrideUpdateKind: kind,
    }))
    await createPackage(app, archive)
    await writeFile(join(dir, name), downloads[kind])
    await assert.rejects(prepareAssets(id, archive, dir, undefined))
    await assert.rejects(prepareAssets(id === 'linux-x64' ? 'mac-arm64' : 'linux-x64', archive, dir, key))
    await prepareAssets(id, archive, dir, key)
    assert.equal(await readFile(join(dir, 'ImageStride-update-public-' + id + '.pem'), 'utf8'), publicKey)
    const sums = join(dir, 'SHA256SUMS-' + id + '.txt')
    assert.equal(await readFile(sums, 'utf8'), sha(downloads[kind]) + '  ' + name + '\n')
    run('sign', keys, notes, dir, '--target', id)
    run('verify', key, dir, '--target', id)
    const file = join(dir, 'ImageStride-update-' + id + '.json')
    const manifest = verifyManifest(await readFile(file), await readFile(file + '.sig'), publicKey, pkg.version, kind)
    assert.equal(manifest.files[0].name, name)
    assert.throws(() => run('sign', keys, notes, dir, '--target', id))
    await writeFile(join(dir, name), 'different')
    await writeFile(sums, sha(Buffer.from('different')) + '  ' + name + '\n')
    assert.throws(() => run('verify', key, dir, '--target', id), /发行文件与签名清单不符/)
  }
  assert.throws(() => run('verify', key, dir, '--target', 'mac-x64'), /用法/)
})

test('旧 Windows v1 清单仍固定含安装版、免安装版且资产名不变', () => {
  assert.equal(manifestName, 'ImageStride-update.json')
  const { manifest, key, raw, signature } = signed()
  assert.equal(manifest.platform, 'win32')
  assert.equal(manifest.arch, 'x64')
  assert.deepEqual(manifest.files.map((file: { name: string }) => file.name), [
    'ImageStride-1.10.0-win-x64-setup.exe', 'ImageStride-1.10.0-win-x64-portable.zip',
  ])
  for (const kind of ['setup', 'portable']) assert.deepEqual(verifyManifest(raw, signature, key, version, kind), manifest)
})

for (const { id, kind, platform, arch, suffix } of platforms) {
  const other = kind === 'dmg' ? 'appimage' : 'dmg'
  const name = 'ImageStride-' + version + '-' + suffix
  const json = 'ImageStride-update-' + id + '.json'

  test(id + ' 必须匹配正式包、系统、架构与类型，可信私钥签出的错误目标也须拒绝', () => {
    assert.equal(detectKind(true, platform, arch, kind), kind)
    assert.equal(detectKind(false, platform, arch, kind), 'manual')
    assert.equal(detectKind(true, platform, arch === 'arm64' ? 'x64' : 'arm64', kind), 'manual')
    for (const type of ['setup', 'portable', other, undefined])
      assert.equal(detectKind(true, platform, arch, type), 'manual')
    const { key, privateKey, manifest, raw, signature } = signed(kind)
    assert.equal(verifyManifest(raw, signature, key, version, kind).files[0].name, name)
    assert.throws(() => verifyManifest(raw, signature, key, version, other), /invalid/)
    assert.throws(() => verifyManifest(raw, signature, key, version, 'portable'), /invalid/)
    const [file] = manifest.files
    for (const patch of [
      { version: current }, { platform: 'win32' }, { arch: 'ia32' }, { files: [file, file] },
      { files: [{ ...file, kind: other }] }, { files: [{ ...file, name: assetName(version, other) }] },
      { files: [{ ...file, name: name.toUpperCase() }] }, { files: [{ ...file, size: -1 }] },
    ]) {
      const raw = Buffer.from(JSON.stringify({ ...manifest, ...patch }))
      assert.throws(() => verifyManifest(raw, sign(null, raw, privateKey), key, version, kind), /invalid/)
    }
  })

  test(id + ' 缺包、签名无效、资产长度与签名不符时无新版提示，拒绝其他系统的包', async (t) => {
    const { service, overrides, release, requests } = await fixture(t, kind)
    const assets = release.assets.filter((item) => item.name !== name)
    overrides.set(latest, () => Response.json({ ...release, assets }))
    assert.equal((await service.check()).error, 'unavailable')
    assert.equal(service.snapshot().version, undefined)
    assert.deepEqual(requests, [latest])
    overrides.clear()
    overrides.set(url(json + '.sig'), () => new Response(Buffer.alloc(64)))
    assert.equal((await service.check()).error, 'signature')
    overrides.clear()
    release.assets.find((item) => item.name === name)!.size++
    assert.equal((await service.check()).error, 'integrity')
    assert.equal((await service.download()).version, undefined)
    assert.ok(requests.every((href) => [latest, url(json), url(json + '.sig')].includes(href)))
  })

  test(id + ' 校验文件与落盘内容，只允许用户定位完整包，不能执行、切换目录或退出', async (t) => {
    const { service, requests, overrides, folder, launches, swaps, phases, revealed, destination,
      failures, quarantineSteps } = await fixture(t, kind)
    failures.portable = false
    const checked = await service.check()
    assert.equal(checked.verified, true)
    assert.equal(checked.notes, '已签名')
    assert.deepEqual(requests, [latest, url(json), url(json + '.sig')])
    const data = downloads[kind]
    for (const corrupt of [data.subarray(1), Buffer.alloc(data.length), Buffer.concat([data, data])]) {
      overrides.set(url(name), () => new Response(corrupt))
      assert.equal((await service.download()).error, 'integrity')
      assert.deepEqual(await readdir(folder), [])
    }
    overrides.clear()
    assert.deepEqual(quarantineSteps, [])
    assert.equal((await service.download()).phase, 'ready')
    const path = await destination()
    assert.deepEqual(await readFile(path), data)
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o177, 0)
    assert.deepEqual(revealed, [])
    assert.equal(await service.install(), false)
    assert.equal((await service.reveal()).phase, 'ready')
    assert.deepEqual(revealed, [path])
    assert.deepEqual(quarantineSteps, kind === 'dmg' ? [true, false, false] : [])
    await writeFile(path, Buffer.alloc(data.length))
    assert.equal((await service.reveal()).error, 'integrity')
    assert.deepEqual(revealed, [path])
    assert.ok(requests.slice(3).every((href) => href === url(name)))
    assert.deepEqual(launches, [])
    assert.deepEqual(swaps, [])
    assert.ok(!phases.includes('installing'))
  })
}

test('DMG 缺少下载隔离属性时不交付，定位前隔离丢失也须拒绝', async (t) => {
  const { service, failures, folder, revealed } = await fixture(t, 'dmg')
  await service.check()
  failures.quarantine = true
  assert.equal((await service.download()).error, 'quarantine')
  assert.deepEqual(await readdir(folder), [])
  failures.quarantine = false
  assert.equal((await service.download()).phase, 'ready')
  failures.quarantine = true
  assert.equal((await service.reveal()).error, 'quarantine')
  assert.deepEqual(revealed, [])
})
