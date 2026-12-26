'use strict'

// Comfy-Org's INT8 ConvRot repacks. The repository revision differs across
// hubs. Each mirror must return the very same pinned SHA-256 object.
const repo = 'Comfy-Org/Qwen-Image-2.1'
const hfRevision = 'aacf31a6d48e707f352ecba714cee0680da3479b'
const msRevision = '5dc8a8352312860d67e07cc9bee310dc7ed3e55c'
const msTurbo = '8c798285d642b81a1af415b70f2e444e809820d7'

function asset(id, name, folder, file, bytes, sha256, community) {
  const path = '/' + folder + '/' + file
  const hf = '/' + (community?.repo ?? repo) + '/resolve/' + (community?.revision ?? hfRevision) + path
  const sources = [
    { label: 'HF 镜像', url: 'https://hf-mirror.com' + hf },
    { label: 'Hugging Face', url: 'https://huggingface.co' + hf },
  ]
  if (!community) {
    const ms = '/models/' + repo + '/resolve/' + (id === 'turbo' ? msTurbo : msRevision) + path
    sources.unshift({ label: '魔搭 · 国内直连', url: 'https://www.modelscope.cn' + ms })
  }
  return Object.freeze({
    id,
    name,
    folder,
    file,
    bytes,
    sha256,
    sources: Object.freeze(sources.map(Object.freeze)),
  })
}

const manifest = Object.freeze([
  asset(
    'turbo',
    'Qwen-Image 2.1 Turbo · INT8',
    'diffusion_models',
    'qwen_image_2.1_turbo_int8_convrot.safetensors',
    7256787829,
    '8144a0182964aa8403ad6dbc011db837304167d235161b9aabaa8532e967314c',
  ),
  asset(
    'turbo4',
    'Qwen-Image 2.1 Turbo · INT4',
    'diffusion_models',
    'qwen_image_2.1_turbo_int4_convrot.safetensors',
    3666512176,
    '1ea2e40d3cdac4eb06a05bcd0dbeaf67f131ba01d3ed0519708ca61a6efed29e',
    {
      repo: 'toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot',
      revision: 'ff3c5cfb09e9c2fb7b6e2049539bc73ed28d7b10',
    },
  ),
  asset(
    'standard',
    'Qwen-Image 2.1 · INT8',
    'diffusion_models',
    'qwen_image_2.1_int8_convrot.safetensors',
    7256783064,
    'cb74113cb03faecd79611b01fd7fd642f0aa60d6f0b95086abee214d75eaa57d',
  ),
  asset(
    'text',
    'Qwen3-VL 8B 编码器 · INT8',
    'text_encoders',
    'qwen3vl_8b_int8_convrot.safetensors',
    9350798360,
    '8bfd0f6e12abf2d2d697ecc888e5e90b0d6741d6708f05799f53afa560452e8f',
  ),
  asset(
    'text4',
    'Qwen3-VL 8B 编码器 · INT4',
    'text_encoders',
    'qwen3vl_8b_int4_convrot.safetensors',
    6880836952,
    'e5487b6943ea47aafdf8a9cf5b26a34d548cdb641d14af1d2e1c1136910cab63',
    {
      repo: 'toxicdog/Qwen-Image-2.1-INT4ConvRot-ComfyUI',
      revision: '24bc7ee4fa04a19a013df8d53f66d22f6e61dc0c',
    },
  ),
  asset(
    'vae',
    'Qwen-Image 2.1 VAE · BF16',
    'vae',
    'qwen_image_2.1_vae_bf16.safetensors',
    675509688,
    'bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9',
  ),
])

function required(variant = 'turbo') {
  if (variant === 'turbo4') return ['turbo4', 'text4', 'vae']
  if (variant !== 'turbo' && variant !== 'standard') throw Error('未知的千问模型版本')
  return [variant, 'text', 'vae']
}

module.exports = { manifest, required }
