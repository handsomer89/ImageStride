import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { packs } from '../../desktop/generation/engine-catalog.cjs'

// Tiny, inert files with the same layout as the upstream release. No actual
// Python interpreter, GPU library, model, ComfyUI installation or network.
export async function writeRuntime(folder: string, edition = 'nvidia') {
  const pack = packs.find((item: { id: string }) => item.id === edition)
  const portable = join(folder, 'ComfyUI_windows_portable')
  const lib = 'python_embeded/Lib/site-packages/'
  const files: Record<string, string> = {
    'ComfyUI/comfyui_version.py': '__version__ = "' + pack.version + '"',
    'ComfyUI/comfy_extras/nodes_qwen.py': 'class TextEncodeQwenImage21():\nclass QwenImage21Cache():',
    'ComfyUI/comfy/quant_ops.py': 'convrot_w4a4',
    'ComfyUI/comfy/ldm/qwen_image21/model.py': 'model',
    'ComfyUI/comfy/sd.py': 'loader',
    [lib + 'comfy_kitchen/__init__.py']: 'kitchen',
    [lib + 'torch/__init__.py']: 'torch',
    [lib + 'torch/lib/torch_cpu.dll']: 'CPU',
    [lib + 'torch/lib/' + pack.library]: edition,
    ['python_embeded/python' + (edition === 'amd' ? '312' : '313') + '._pth']: 'path',
    'python_embeded/python.exe': 'inert',
  }
  await Promise.all(
    Object.entries(files).map(async ([file, data]) => {
      await mkdir(dirname(join(portable, file)), { recursive: true })
      await writeFile(join(portable, file), data)
    }),
  )
  return portable
}
