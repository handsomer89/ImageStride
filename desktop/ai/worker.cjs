const { createRuntime } = require('./runtime.cjs')
const runtime = createRuntime()
process.parentPort.on('message', async ({ data }) => {
  try {
    let last = 0
    const onProgress = (done, total) => {
      if (performance.now() - last >= 100 || done === total) {
        last = performance.now()
        process.parentPort.postMessage({ progress: { done, total } })
      }
    }
    process.parentPort.postMessage(await runtime.infer({ ...data, onProgress }))
  } catch {
    // Driver and filesystem errors may include the local profile path.
    console.error('本地模型运行失败', data.task)
    process.parentPort.postMessage({ error: '本地模型运行失败，请检查可用内存或在模型中心重新安装' })
  }
})
