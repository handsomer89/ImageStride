'use strict'

const { cardRoute, route } = require('./providers.cjs')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { version: ort } = require('onnxruntime-node/package.json')
const { definition } = require('../models/manifest.cjs')
const { createSampleCache } = require('./sample-cache.cjs')

const digest = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const bin = (length) => Math.round(Math.log2(length) * 4)
const ready = (row) => !!row?.cold.length && row.warm.length >= 2
const cost = (row, free) => {
  const average = (values) => values.reduce((a, b) => a + b, 0) / values.length
  // Amortize session creation over a short batch. RSS is approximate, so
  // only penalize large increases under current host memory pressure.
  const time = 0.2 * average(row.cold) + 0.8 * average(row.warm)
  return time * (1 + Math.min(0.5, Math.max(0, row.memoryMiB / Math.max(1, free) - 0.1)))
}

function workload({ id, width, height, rect, denoiseWindow, strengthMap, transfer }) {
  const shape = id === 'yunet' ? [640, 640] : [bin(width), bin(height)]
  if (transfer) shape.push('rgb16', transfer)
  if (rect) shape.push(bin(rect.w), bin(rect.h))
  if (denoiseWindow) shape.push(bin(denoiseWindow.fullWidth), bin(denoiseWindow.fullHeight))
  return [id, definition(id).sha256, id === 'sam-decoder' && definition('sam-encoder').sha256, shape, !!strengthMap]
}

function light({ id, width, height, compact }) {
  // YuNet starts tiled scans above 850. Never switch to an unmeasured
  // accelerator on a large request or on an export-only network.
  return id === 'sface' || (id === 'yunet' && Math.min(width, height) >= 12 && Math.max(width, height) <= 850) ||
    (!compact && id === 'matte' && Math.max(width, height) <= 256)
}

function decide(cards, cpu, free, explore, compact) {
  const initial = cards[0]
  if (!initial) return { selection: 'default' }
  if (explore) {
    for (const candidate of [...cards.slice(0, compact ? 1 : 2), cpu]) {
      const { row } = candidate
      if (row?.failed || ready(row)) continue
      // Don't keep switching to a cold provider when the session is evicted
      // between every call. Wait for natural reuse of the primary session.
      if (row?.cold.length >= 3 || row?.warm.length >= 3) {
        if (candidate === initial) break
        continue
      }
      return { selected: candidate, selection: 'sample' }
    }
  }
  const ranked = [...cards, cpu].filter(({ row }) => ready(row))
    .sort((a, b) => cost(a.row, free) - cost(b.row, free))
  if (ranked.length >= 2 && ready(initial.row)) {
    const comparison = ranked[0] === initial ? ranked[1] : initial
    if (cost(ranked[0].row, free) < 0.85 * cost(comparison.row, free))
      return { selected: ranked[0], selection: 'measured' }
  }
  return { selected: initial, selection: 'default' }
}

function createSelector({ profile, version, compact, now = Date.now, freeMiB = () => os.freemem() / 2 ** 20 }) {
  const cache = createSampleCache(profile, now)
  let machine

  function plan(input, adapters, preferred, queued) {
    const { deviceIds, gpu } = input
    const manual = preferred === 'cpu' || adapters?.some((card) => card.key === preferred)
    if ((!gpu && preferred !== 'cpu') || (gpu && !deviceIds?.length)) return
    machine ??= [version, ort, os.platform(), os.release(), os.arch(), os.cpus()[0]?.model,
      os.availableParallelism(), Math.round(os.totalmem() / 2 ** 30), !!compact]
    const model = workload(input)
    function candidate(device, card) {
      const key = digest([machine, model, device, card && [card.key, card.gpu, card.vramGiB, card.driver]])
      return { key, row: cache.get(key), id: card && cardRoute(card) }
    }
    const cpu = candidate('cpu')
    const cards = gpu ? deviceIds.map((id) => {
      const card = adapters?.find((item) => cardRoute(item) === id)
      if (card) return candidate(card.provider ?? 'dml', card)
    }) : []
    // Never trust a cached DXGI index, even when the card list has changed.
    if (cards.some((card) => !card)) return
    const eligible = cards.filter((item) => manual || !item.row?.failed)
    const free = freeMiB()
    const { selection, selected } = manual
      ? { selection: 'manual', selected: gpu ? eligible[0] : cpu }
      : decide(eligible, cpu, free, !queued && free >= 2048 && light(input), compact)
    const order = eligible.map(({ id }) => id)
    if (selected && selected !== cpu) order.unshift(...order.splice(order.indexOf(selected.id), 1))
    return {
      options: { deviceIds: order, cpuFirst: selected === cpu, measure: true, retry: true },
      record(result) {
        const { failed, backend, deviceId, cold, sampleMs, memoryMiB } = result
        const actual = backend === 'CPU' ? cpu : cards.find(({ id }) => id === route(backend, deviceId))
        if (!actual || !Array.isArray(failed)) return 'default'
        for (const fault of failed) {
          const entry = fault.name === 'cpu' ? cpu : cards.find(({ id }) => id === route(fault.name, fault.deviceId))
          if (entry) cache.put(entry.key, { failed: true })
        }
        const values = Array.isArray(sampleMs) ? sampleMs : [sampleMs]
        const valid = !result.reused && result.tiles !== 0 && typeof cold === 'boolean' &&
          values.length <= 3 && values.every((v) => Number.isFinite(v) && v >= 0 && v <= 180000) &&
          Number.isInteger(memoryMiB) && memoryMiB >= 0
        const row = actual.row
        if (valid && !ready(row)) {
          const next = {
            cold: [...(row?.cold ?? [])],
            warm: [...(row?.warm ?? [])],
            memoryMiB: Math.max(memoryMiB, row?.memoryMiB ?? 0),
          }
          let changed = false
          for (let i = 0; i < values.length && !ready(next); i++) {
            const times = cold && i === 0 ? next.cold : next.warm
            if (times.length >= 3) continue
            times.push(Math.max(1, Math.round(values[i])))
            changed = true
          }
          if (changed) cache.put(actual.key, next)
        }
        return manual || actual === selected ? selection : 'default'
      },
    }
  }

  return { load: cache.load, plan, flush: cache.flush }
}

module.exports = { createSelector }
