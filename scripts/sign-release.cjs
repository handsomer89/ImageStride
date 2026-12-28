// Local, offline use only. No publishing, network, command-line passwords
// or Electron dependencies. See docs/updates.md for the release procedure.
const { createPrivateKey, createPublicKey, generateKeyPairSync, sign } = require('node:crypto')
const { mkdir, readFile, realpath, writeFile } = require('node:fs/promises')
const { dirname, isAbsolute, join, relative, resolve, sep } = require('node:path')
const { createInterface } = require('node:readline/promises')
const { Writable } = require('node:stream')
const { version } = require('../package.json')
const {
  assetName,
  digest,
  targets,
  publicPem,
  verifyManifest,
} = require('../desktop/update-manifest.cjs')

const root = resolve(__dirname, '..')
const publicName = 'ImageStride-update-public.pem'
const privateName = 'ImageStride-update-private.pem'

async function password(confirm) {
  // For unattended verification of the tool, accept a secret only on stdin.
  if (!process.stdin.isTTY) {
    const parts = []
    for await (const part of process.stdin) parts.push(part)
    const value = Buffer.concat(parts)
      .toString('utf8')
      .replace(/\r?\n$/, '')
    if (value.length < 16 || /[\r\n]/.test(value)) throw Error('请通过标准输入提供至少 16 字符的单行密码。')
    return value
  }
  const prompt = createInterface({
    input: process.stdin,
    output: new Writable({
      write(_data, _enc, done) {
        done()
      },
    }),
    terminal: true,
    historySize: 0,
  })
  try {
    process.stderr.write('私钥密码（至少 16 个字符，不回显） ')
    const value = await prompt.question('')
    if (value.length < 16) throw Error('密码太短')
    if (confirm) {
      process.stderr.write('\n再次输入密码 ')
      if ((await prompt.question('')) !== value) throw Error('密码不一致')
    }
    return value
  } finally {
    prompt.close()
    process.stderr.write('\n')
  }
}

async function generate(dir) {
  if (!isAbsolute(dir)) throw Error('请提供仓库外的新目录绝对路径。')
  const parent = await realpath(dirname(dir))
  const path = relative(await realpath(root), parent)
  if (!path.startsWith('..' + sep) && path !== '..' && !isAbsolute(path))
    throw Error('禁止在仓库内保存密钥。')
  const passphrase = await password(true)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { format: 'pem', type: 'spki' },
    privateKeyEncoding: { format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase },
  })
  await mkdir(dir, { mode: 0o700 })
  await writeFile(join(dir, privateName), privateKey, { flag: 'wx', mode: 0o600 })
  await writeFile(join(dir, publicName), publicKey, { flag: 'wx' })
  console.log('已生成 Ed25519 密钥。请离线保管加密私钥与密码，仅将公钥复制到构建机。')
}

async function inventory(folder, target) {
  const files = []
  for (const kind of target.kinds) {
    const name = assetName(version, kind)
    files.push({ kind, name, ...(await digest(join(folder, name))) })
  }
  const checksums = files.map((file) => file.sha256 + '  ' + file.name + '\n').join('')
  if (checksums !== (await readFile(join(folder, target.sums), 'utf8')).replaceAll('\r\n', '\n'))
    throw Error('发行包不符合 ' + target.sums)
  return files
}

async function main(args) {
  if (args[0] === 'generate' && args.length === 2) return generate(args[1])
  // Preserve the original Windows commands and require an explicit opt-in
  // for any other target. Never infer a target from the signing machine.
  const id = args.at(-2) === '--target' ? args.splice(-2)[1] : 'win-x64'
  const target = targets.find((entry) => entry.id === id)
  const [action, path, notesFile, directory] = args
  const signing = action === 'sign'
  const required = signing ? 3 : 2
  if (!target || (!signing && action !== 'verify') || args.length < required ||
      args.length > required + 1 || args.some((arg) => !arg || arg.startsWith('--')))
    throw Error('用法请参阅 docs/updates.md')
  const folder = resolve((signing ? directory : notesFile) || join(root, 'release', version))
  const publicKey = publicPem(await readFile(signing ? join(path, publicName) : path, 'utf8'))
  if (signing && publicPem(await readFile(join(folder, target.publicName), 'utf8')) !== publicKey)
    throw Error('构建时嵌入的公钥不匹配')
  const files = await inventory(folder, target)
  const file = join(folder, target.manifestName)
  const { platform, arch, kinds } = target
  if (signing) {
    const notes = (await readFile(notesFile, 'utf8')).trim()
    const key = createPrivateKey({
      key: await readFile(join(path, privateName)),
      passphrase: await password(false),
    })
    if (createPublicKey(key).export({ type: 'spki', format: 'pem' }) !== publicKey) throw Error('密钥不匹配')
    const manifest = { format: 'ImageStrideUpdate/1', version, platform, arch, notes, files }
    const raw = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
    const signature = sign(null, raw, key)
    verifyManifest(raw, signature, publicKey, version, kinds[0])
    await writeFile(file, raw, { flag: 'wx' })
    await writeFile(file + '.sig', signature, { flag: 'wx' })
  }
  const manifest = verifyManifest(await readFile(file), await readFile(file + '.sig'), publicKey, version, kinds[0])
  for (const asset of files) {
    const expected = manifest.files.find((item) => item.kind === asset.kind)
    if (asset.size !== expected.size || asset.sha256 !== expected.sha256)
      throw Error('发行文件与签名清单不符')
  }
  console.log('已核验 ImageStride ' + version + ' ' + id + ' 的更新清单、签名与发行包。')
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
