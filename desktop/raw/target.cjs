'use strict'

// Share the allow-list between the worker, development build and packager.
// Unsupported targets have no native executable and use the WASM decoder.
function rawTarget(platform = process.platform, arch = process.arch) {
  const id = platform + '-' + arch
  switch (id) {
    case 'win32-x64':
      return { id, binary: 'imagestride-raw.exe', libraries: ['vcomp140.dll'] }
    case 'darwin-arm64':
      return { id, binary: 'imagestride-raw', libraries: ['libomp.dylib'] }
    case 'linux-x64':
      return { id, binary: 'imagestride-raw', libraries: [] }
  }
}

function rawResources(platform, arch) {
  const target = rawTarget(platform, arch)
  if (!target) return
  return {
    from: '.cache/native-raw/' + target.id,
    to: 'native-raw/' + target.id,
    filter: [target.binary, ...target.libraries],
  }
}

module.exports = { rawTarget, rawResources }
