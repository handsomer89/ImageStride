'use strict'

const { tr } = require('../locale.cjs')
const { storageUsage, oldCache } = require('../storage.cjs')
const { relocate } = require('./migration.cjs')
const { kinds, changed, inaccessible, conflict, noSpace, same, unsafe } = require('./locations.cjs')
const { directoryAt } = require('../generation/weights/files.cjs')

function locationBridge({ locations, models, generation, dialog, win }) {
  let selection, active, picking = false, pending = 0
  function busy() {
    throw Error(tr('请等待推理、下载或生成任务结束'))
  }
  function idle() {
    if (active || picking || pending || models.busy || generation.busy) busy()
  }
  // Reserve both services before their very first await, including a native
  // picker, a queued import, worker startup or a protocol asset response.
  const guard = (handler) => async (...args) => {
    if (active) busy()
    pending++
    try {
      return await handler(...args)
    } finally {
      pending--
    }
  }
  function errorMessage(error) {
    if (error.code === 'ENOSPC' || error.code === 'EDQUOT') return noSpace
    if (error.code === 'EEXIST') return conflict
    if ([changed, inaccessible, conflict, noSpace, unsafe].includes(error.message)) return error.message
    return inaccessible
  }
  const handlers = {
    modelLocations: () => locations.paths,
    storageUsage: () => storageUsage(locations, generation),
    async clearOldCache() {
      idle()
      if (locations.layout.cache === locations.profile) return
      await guard(() => oldCache(locations.profile, true))()
    },
    async reinstallEngine(edition) {
      idle()
      await guard(() => generation.reinstall(edition))()
    },
    async modelPickLocation(kind) {
      idle()
      selection = undefined
      if (!kinds.includes(kind)) throw Error(tr(unsafe))
      picking = true
      try {
        const { filePaths, canceled } = await dialog.showOpenDialog(win, {
          title: kind === 'models' ? tr('选择视觉模型存储位置') : tr('选择千问生成模型存储位置'),
          defaultPath: locations.paths[kind],
          properties: ['openDirectory', 'createDirectory'],
        })
        if (canceled || !filePaths.length) return
        const dir = locations.target(kind, filePaths[0])
        if (same(dir, locations.paths[kind])) return
        const folder = await directoryAt(dir)
        if (!folder) throw Error(inaccessible)
        selection = { kind, dir, folder }
        return dir
      } catch (error) {
        throw Error(tr(errorMessage(error)))
      } finally {
        picking = false
      }
    },
    modelCancelLocation() {
      selection = undefined
      active?.abort()
    },
    async modelChangeLocation(kind, migrate) {
      idle()
      if (!selection || selection.kind !== kind || typeof migrate !== 'boolean') throw Error(tr(changed))
      const { dir, folder } = selection
      selection = undefined
      active = new AbortController()
      const { signal } = active
      try {
        if (await directoryAt(dir) !== folder) throw Error(changed)
        if (kind === 'models') await models.releaseBeforeGeneration()
        else await generation.release()
        const { checked, retained } = await relocate(locations, kind, dir, migrate, signal)
        try {
          await (kind === 'models' ? models : generation).reload(checked)
        } catch {
          // The path switch already committed. Do not send the stale location
          // back to the editor or imply the user should repeat a file move.
          return { ...locations.paths, retained, refreshFailed: true }
        }
        return { ...locations.paths, retained }
      } catch (error) {
        if (signal.aborted) return locations.paths
        throw Error(tr(errorMessage(error)))
      } finally {
        active = undefined
      }
    },
  }
  for (const [name, handler] of Object.entries({ ...models.handlers, ...generation.handlers }))
    handlers[name] = guard(handler)
  return { handlers, guard, close: handlers.modelCancelLocation }
}
module.exports = { locationBridge }
