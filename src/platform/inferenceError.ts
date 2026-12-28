import { translate } from '../i18n/index.ts'

// IPC exceptions must not leak the Electron method, model paths or runtime
// diagnostics. Keep known message keys untranslated until they reach the UI.
export function inferenceMessage(error: unknown) {
  const message = error instanceof Error
    ? error.message.replace(/^Error invoking remote method 'studio:inference': (?:Error: )?/, '')
    : ''
  return translate('en-US', message) !== message ? message : '本地模型运行失败'
}

export function denoiseFailure(error: unknown) {
  const reason = inferenceMessage(error)
  if (reason === '推理超时') return 'AI 降噪超时，预览尚未更新'
  if (reason === 'AI 降噪失败' || reason === '本地模型运行失败') return 'AI 降噪失败，预览尚未更新'
  return reason
}
