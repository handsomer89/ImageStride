'use strict'

// GitHub's immutable release digest and each archive's unpacked stream size.
// The renderer only selects an edition, never a URL, executable or destination.
const version = '0.50.0'
const release = 'https://github.com/Comfy-Org/ComfyUI/releases/download/v' + version + '/'

function pack(id, name, bytes, unpacked, sha256, library) {
  const file = 'ComfyUI_windows_portable_' + id + '.7z'
  return Object.freeze({
    id,
    version,
    name,
    bytes,
    unpacked,
    sha256,
    library,
    file,
    sources: Object.freeze([
      Object.freeze({
        label: 'Comfy-Org · GitHub',
        url: release + file,
        redirectHosts: Object.freeze(['release-assets.githubusercontent.com']),
      }),
    ]),
  })
}

const packs = Object.freeze([
  pack(
    'nvidia',
    'NVIDIA · CUDA',
    1970315900,
    4535225384,
    'ee186ed7678eba4ce4afde6c1d4c0ff8eff708043fa7bf926c2bdb28e7b59f1d',
    'torch_cuda.dll',
  ),
  pack(
    'amd',
    'AMD · ROCm',
    1587621825,
    6282686164,
    'e225d57f159956f0625d7118ce92f6a370e01d71751b7440c55cb3ed8baf7563',
    'torch_hip.dll',
  ),
  pack(
    'intel',
    'Intel · XPU',
    1403003776,
    5442517587,
    '85404bb9242ed73f56c0eef7eb67f766433632744ecd93bfbb4789f6a146bbc7',
    'torch_xpu.dll',
  ),
])

module.exports = { packs }
