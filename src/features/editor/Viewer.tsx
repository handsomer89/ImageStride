import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { paintSpot } from '../../engine/healing/spotPreview'
import { monitor } from '../../app/previewMonitor'
import { displayDemand } from '../../engine/displayDemand'
import { inspectionLabel } from './toolLabels'
import { tr } from '../../i18n/index'
import type { MouseEvent } from 'react'
import { Check, Eye, ImagePlus, Maximize, Minus, Plus, ScanSearch, X } from 'lucide-react'
import './viewer.css'
import { full } from './canvas/crop'
import CropControls from './canvas/CropControls'
import CropFrame from './canvas/CropFrame'
import FaceBoxes, { type FaceBoxLayer } from '../portrait/FaceBoxes'
import { useCrop } from './canvas/useCrop'
import type { MaskPoint } from '../../engine/masks/brush'
import type { Warp } from '../../engine/liquify'
import { hitLayer, paintWhenReady, renderLayers, reuseLayerImage, type Layer } from '../../engine/layers'
import { layerPoint } from '../../engine/layerGeometry'
import { decodeVariant } from '../../engine/develop/settings'
import { useOriginalPatch, usePixelInspection } from './usePixelInspection'
import { fitColorCandidate, fitColorEdge } from './previewQuality'
import type { OutputFit } from './outputFit'
import { fitSurface, refineFitColor, type FitSurface } from './fitColor'
import { originalWindow, visiblePixels } from './pixelWindow'
import PixelTile from './PixelTile'

import type { Crop, Photo } from '../../core/model'

export type ViewCommand = 'in' | 'out' | 'fit' | 'actual'
type ViewerProps = {
  /** Committed source. A compatible portrait draft may reuse its inspection. */
  photo?: Photo
  portraitDraft?: Photo['edit']
  displayEdge?: { current: number }
  onFit?: (edge: number, controller: AbortController) => void
  outputFit?: OutputFit
  onFitHistogram?: (image?: HTMLCanvasElement) => void
  fitGpu?: boolean
  precisionStatus?: string
  precisionWarning?: boolean
  precisionPending?: boolean
  renderSettings?: object
  backgroundBusy?: boolean
  faceBoxes?: FaceBoxLayer
  zoomCommand?: { current: ((command: ViewCommand) => void) | null }
  layers?: Layer[]
  onLayerDrag?: (next: Layer, done: boolean) => void
  guides?: boolean
  onCropGuides?: (enabled: boolean) => void
  original: HTMLCanvasElement
  edited: HTMLCanvasElement
  alternative?: HTMLCanvasElement
  effectLabel?: string
  alternativeLabel?: string
  pin?: {
    kind: 'light' | 'focus' | 'white'
    position?: Point
    move: (x: number, y: number, done: boolean) => void
  }
  reference?: HTMLCanvasElement
  width: number
  height: number
  filename: string
  crop: Crop | null
  mode: 'single' | 'compare' | 'reference'
  tool: 'hand' | 'crop' | 'heal' | 'liquify'
  onPaint?: (points: MaskPoint[], done: boolean) => void
  onWarp: (path: Warp[], final: boolean) => void
  showOriginal: boolean
  onCrop: (crop: Crop | null) => void
  onCancel: () => void
  onHeal: (x: number, y: number, radius: number) => void
  onPickReference: () => void
  revision: number
}

type Size = { w: number; h: number }
type Point = { x: number; y: number }
type View = Point & { zoom: number; physical?: number }
const fit = { x: 0.5, y: 0.5, zoom: 1 }
const limit = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
const inside = (p: Point) => p.x >= 0 && p.y >= 0 && p.x <= 1 && p.y <= 1

function fitScale(pane: Size, photo: Size) {
  return Math.min(Math.max(1, pane.w - 40) / photo.w, Math.max(1, pane.h - 40) / photo.h)
}

// The two panes share a normalized focus and magnification relative to "fit".
// Different image aspect ratios and different preview resolutions are allowed.
function frameAt(pane: Size, photo: Size, view: View) {
  const scale = fitScale(pane, photo) * view.zoom
  const w = photo.w * scale
  const h = photo.h * scale
  return { x: pane.w / 2 - view.x * w, y: pane.h / 2 - view.y * h, w, h }
}

function zoomAt(current: View, nextZoom: number, anchor: Point): View {
  if (nextZoom <= 1) return { ...fit, zoom: nextZoom }
  const t = current.zoom / nextZoom
  return {
    zoom: nextZoom,
    x: limit(anchor.x + (current.x - anchor.x) * t, 0, 1),
    y: limit(anchor.y + (current.y - anchor.y) * t, 0, 1),
  }
}

function localPoint(event: MouseEvent, frame: Crop) {
  const bounds = event.currentTarget.getBoundingClientRect()
  return {
    x: (event.clientX - bounds.left - frame.x) / frame.w,
    y: (event.clientY - bounds.top - frame.y) / frame.h,
  }
}

// Only refresh the pixel buffer on actual edits. Pan and zoom just transform it.
function Preview({
  image,
  crop,
  revision,
  layers,
  fitPhoto,
  surface,
  outputFit,
  atFit,
  fitGpu,
}: {
  image: HTMLCanvasElement
  crop: Crop
  revision: number
  layers?: Layer[]
  fitPhoto?: Photo
  surface?: FitSurface
  outputFit?: OutputFit
  atFit: boolean
  fitGpu?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const last = useRef<HTMLCanvasElement | null>(null)
  const { x, y, w, h } = crop
  useLayoutEffect(() => {
    const canvas = ref.current!
    const iw = image.width
    const ih = image.height
    if (!iw || !ih) return
    return paintWhenReady(layers, () => {
      // A local patch is valid only on the exact ungraded working frame.
      const previous = canvas.dataset.colorFit ? null : last.current
      last.current = !layers?.length && !x && !y && w === 1 && h === 1 ? image : null
      if (previous && last.current && paintSpot(canvas, image, previous)) return
      if (canvas.dataset.colorFit) delete canvas.dataset.colorFit
      canvas.width = Math.max(1, Math.round(iw * w))
      canvas.height = Math.max(1, Math.round(ih * h))
      if (surface?.restore(canvas)) return
      // A readback can otherwise switch Chromium's resampling backend between
      // two revisions of the same translucent layer, diverging from PNG export.
      canvas
        .getContext('2d', { willReadFrequently: true })!
        .drawImage(image, x * iw, y * ih, w * iw, h * ih, 0, 0, canvas.width, canvas.height)
      if (layers?.length) renderLayers(canvas, layers, crop)
    })
  }, [image, x, y, w, h, revision, layers, surface, outputFit])
  useLayoutEffect(() => outputFit?.bind(ref.current!), [image, revision, layers, outputFit])
  useLayoutEffect(() => {
    const canvas = ref.current!
    return () => surface?.park(canvas)
  }, [surface])
  useLayoutEffect(() => {
    // A pan outside the inspection tile may have remounted the proxy already.
    if (atFit && surface?.restore(ref.current!)) return
    if (fitPhoto && surface) return refineFitColor(fitPhoto, ref.current!, surface, fitGpu)
  }, [fitPhoto, surface, atFit, fitGpu, image, x, y, w, h, revision, layers])
  return <canvas ref={ref} />
}

export default function Viewer(props: ViewerProps) {
  // Drafts belong to one image and are discarded on cancel or image switch.
  return (
    <Workspace
      {...props}
      key={JSON.stringify([props.filename, props.width, props.height, props.tool === 'crop', props.crop])}
    />
  )
}

function Workspace(props: ViewerProps) {
  const {
    original,
    edited,
    reference,
    width,
    height,
    filename,
    tool,
    revision,
    showOriginal,
    onCrop,
    onCancel,
    onHeal,
    onPickReference,
  } = props
  const cropping = tool === 'crop'
  const mode = cropping ? 'single' : props.mode
  const crop = cropping ? full : (props.crop ?? full)
  const [peek, setPeek] = useState(false)
  const [brush, setBrush] = useState(32)
  const [diameter, setDiameter] = useState(130)
  const warping = tool === 'liquify'
  const painting = !!props.onPaint && !cropping && tool === 'hand'
  const [paintSize, setPaintSize] = useState(48)
  const paint = useRef<{ id: number; points: MaskPoint[] } | null>(null)
  const brushWidth = painting ? paintSize : warping ? diameter : brush
  const stroke = useRef<{ id: number; last: Point; path: Warp[] } | null>(null)
  const positioning = useRef<{ id: number; point: Point } | null>(null)
  const layerDrag = useRef<{ id: number; offset: Point; layer: Layer } | null>(null)
  const [position, setView] = useState<View>(fit)
  const [area, setArea] = useState({ w: 0, h: 0, dpr: 1 })
  const viewport = useRef<HTMLDivElement>(null)
  const cursor = useRef<HTMLSpanElement>(null)
  const pan = useRef<{ pointer: number; view: View; point: Point } | null>(null)
  // Avoid placing only the right-hand image at a half CSS pixel. Chromium
  // resamples that pane again, making identical details look softer.
  const divider = area.w % 2 === 0 ? 2 : 1
  const pane = { w: mode === 'single' ? area.w : (area.w - divider) / 2, h: area.h }
  const size = { w: Math.max(1, Math.round(width * crop.w)), h: Math.max(1, Math.round(height * crop.h)) }
  const base = fitScale(pane, size)
  const dpr = cropping ? 1 : area.dpr
  const actual = 1 / (base * dpr)
  // A 100% inspection stays at 1:1 even when the window is resized, the
  // filmstrip is hidden or the user switches to two comparison panes.
  const view = position.physical ? { ...position, zoom: position.physical * actual } : position
  const percent = Math.round((view.zoom / actual) * 100)
  const photo = tool === 'hand' && !painting && !props.pin && !props.alternative ? props.photo : undefined
  const originalVisible = showOriginal || peek
  const tile = visiblePixels(frameAt(pane, size, view), pane, dpr)
  useLayoutEffect(() => {
    if (!props.displayEdge || !area.w || !area.h) return
    // The interactive crop canvas uses CSS coordinates. Its input still
    // needs physical pixels on Retina and other scaled displays.
    const scale = cropping ? area.dpr : 1
    props.displayEdge.current = displayDemand(tile.imageWidth * scale, tile.imageHeight * scale, crop.w, crop.h)
  }, [props.displayEdge, tile.imageWidth, tile.imageHeight, crop.w, crop.h, cropping, area])
  const [panning, setPanning] = useState(false)
  const viewportKey = useMemo(() => ({ position, area }), [position, area])
  const proxy = edited.width < width || edited.height < height
  const ratio = proxy && mode === 'single' && !props.backgroundBusy
    ? Math.max(
        tile.imageWidth / Math.max(1, Math.round(edited.width * crop.w)),
        tile.imageHeight / Math.max(1, Math.round(edited.height * crop.h)),
      )
    : 0
  // A larger pane or a new DPR can outgrow an already decoded fit image.
  // Magnification still belongs to pixel inspection, never a zoom-sized proxy.
  const fitTarget = photo?.raw && ratio > 1 && view.zoom === 1 && !view.physical && !props.portraitDraft &&
    !originalVisible && !panning ? displayDemand(tile.imageWidth, tile.imageHeight, crop.w, crop.h) : 0
  useLayoutEffect(() => {
    const fit = props.onFit
    if (!fit || !fitTarget) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => fit(fitTarget, controller), 220)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [fitTarget, props.onFit])
  // A change to the working image, computed edit, crop or backend invalidates
  // the parked display even if a later undo restores the same edit object.
  const atFit = view.zoom === 1 && !view.physical && ratio <= 1
  const source = mode === 'single' && !originalVisible && !props.layers?.length &&
    !props.portraitDraft && props.onFit ? photo : undefined
  const surface = useMemo(() => {
    if (!source || !fitColorCandidate(source) || !fitColorEdge(source, {
      width: Math.round(edited.width * crop.w), height: Math.round(edited.height * crop.h),
    })) return
    return fitSurface(source, props.onFitHistogram)
  }, [source?.id, source?.edit, source?.precisionSource, source?.width, source?.height, source?.raw,
    source?.sample, source?.transparent, edited, props.fitGpu,
    revision, props.renderSettings, props.onFitHistogram, crop.x, crop.y, crop.w, crop.h, dpr])
  useLayoutEffect(() => surface?.watch(), [surface])
  const inspection = usePixelInspection(photo, {
    preferFit: !!surface?.calibrated && atFit,
    revision,
    settings: props.renderSettings,
    view: viewportKey,
    tile,
    ratio,
    moving: panning || originalVisible || !!props.portraitDraft,
    portraitDraft: props.portraitDraft,
  })
  const session = useCrop({
    initial: props.crop,
    photo: { w: width, h: height },
    guides: props.guides,
    onCropGuides: props.onCropGuides,
    onCrop,
    onCancel,
    zoom: (reset, box) => {
      // At actual size show the current crop, including an off-centre
      // selection. Avoid empty gutters on an axis that already fits.
      const focus = (center: number, extent: number, pixels: number) => {
        const inset = Math.min(0.5, extent / pixels / 2)
        return limit(center, inset, 1 - inset)
      }
      setView(
        reset
          ? fit
          : {
              x: focus(box.x + box.w / 2, pane.w, width),
              y: focus(box.y + box.h / 2, pane.h, height),
              zoom: 1 / base,
            },
      )
    },
  })
  const visible = cropping ? session.box : crop
  const dimensions = `${Math.max(1, Math.round(visible.w * width))} × ${Math.max(1, Math.round(visible.h * height))}`
  const scaleHint =
    !inspection.frame && proxy
      ? '按原片比例显示 · 可用时自动加载高清，也可点击「原片检查」核对细节'
      : '按实际像素显示 · Ctrl + 1'
  const quality = originalVisible || !inspection.frame
    ? inspection.loading && !originalVisible ? 'loading' : 'proxy'
    : 'ready'
  const fullOriginal =
    original.width === width &&
    original.height === height &&
    !(photo?.raw && decodeVariant(photo.edit.develop))
  const before =
    inspection.active && inspection.frame && photo && (originalVisible || mode === 'compare')
      ? fullOriginal
        ? originalWindow(tile, crop, width, height, 0, false)
        : originalWindow(tile, crop, photo.width, photo.height, photo.edit.rotation, photo.edit.mirror)
      : undefined
  const originalPatch = useOriginalPatch(
    inspection.active && inspection.frame ? photo : undefined,
    fullOriginal ? undefined : before,
  )
  const beforeSource = fullOriginal ? original : originalPatch.patch?.bitmap
  const readingOriginal = !!before && !beforeSource

  useLayoutEffect(() => {
    const el = viewport.current!
    const update = () => setArea({ w: el.clientWidth, h: el.clientHeight, dpr: window.devicePixelRatio || 1 })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    window.addEventListener('resize', update)
    update()
    const blockScroll = (e: globalThis.WheelEvent) => e.preventDefault()
    el.addEventListener('wheel', blockScroll, { passive: false })
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      el.removeEventListener('wheel', blockScroll)
    }
  }, [])

  // A display change need not resize the CSS pane. Some Chromium hosts
  // also skip the media event, so reuse the RAW editor's existing sample.
  useLayoutEffect(() => {
    const scale = window.matchMedia(`(resolution: ${area.dpr}dppx)`)
    const update = () => {
      const dpr = window.devicePixelRatio || 1
      if (area.dpr !== dpr) setArea(prev => ({ ...prev, dpr }))
    }
    scale.addEventListener('change', update)
    const stop = props.onFit && monitor?.(update)
    return () => { stop?.(); scale.removeEventListener('change', update) }
  }, [area.dpr, props.onFit])

  function zoom(factor: number, point: Point = view) {
    const next = limit(view.zoom * factor, Math.min(actual, 1) / 4, Math.max(8 * actual, 2))
    setView({ ...zoomAt(view, next, point), physical: inspection.active ? next / actual : undefined })
  }
  function actualPixels(anchor: Point = view) {
    setView({ ...zoomAt(view, actual, anchor), physical: 1 })
  }
  function fitWindow() {
    const show = () => {
      if (inspection.active) inspection.close()
      setView(fit)
    }
    if (surface) surface.returnToFit(show)
    else show()
  }
  useLayoutEffect(() => {
    const handle = props.zoomCommand
    if (!handle) return
    handle.current = (command) => {
      if (!Number.isFinite(base) || base <= 0) return
      if (command === 'fit') fitWindow()
      else if (command === 'actual') actualPixels()
      else zoom(command === 'in' ? 1.25 : 0.8)
    }
    return () => {
      handle.current = null
    }
  })

  function renderPane(side: 'left' | 'right') {
    const primary = side === 'right'
    const isRef = !primary && mode === 'reference'
    const alternate = !primary && mode === 'compare' && !originalVisible && props.alternative
    const useOriginal = (!primary && !alternate) || originalVisible
    const image = isRef ? reference : useOriginal ? original : alternate || edited
    const pin = primary && tool === 'hand' && !useOriginal && !painting ? props.pin : undefined
    const location = pin?.position && {
      x: (pin.position.x - crop.x) / crop.w,
      y: (pin.position.y - crop.y) / crop.h,
    }
    const toFull = (p: Point) => ({
      x: crop.x + limit(p.x, 0, 1) * crop.w,
      y: crop.y + limit(p.y, 0, 1) * crop.h,
    })
    const healing = primary && (tool === 'heal' || warping || painting) && !originalVisible
    const frame = frameAt(pane, isRef && image ? { w: image.width, h: image.height } : size, view)
    const pixels = inspection.frame && !isRef && (useOriginal ? before && beforeSource : inspection.frame)
    if (pixels) {
      frame.x = Math.round(frame.x * dpr) / dpr
      frame.y = Math.round(frame.y * dpr) / dpr
      frame.w = tile.imageWidth / dpr
      frame.h = tile.imageHeight / dpr
    } else if (mode !== 'single') {
      frame.x = Math.round(frame.x)
      frame.y = Math.round(frame.y)
    }
    const label = isRef
      ? '参考图'
      : useOriginal
        ? '原图'
        : alternate
          ? (props.alternativeLabel ?? '经典祛瑕')
          : (props.effectLabel ?? '效果图')
    const hideCursor = () => {
      if (primary && cursor.current) cursor.current.hidden = true
    }

    return (
      <div
        className="isv-pane"
        key={side}
        aria-label={tr(label)}
        data-action={pin ? 'place' : healing ? 'heal' : cropping ? 'crop' : 'pan'}
        onWheel={(e) => {
          if (stroke.current || session.dragging.current || pan.current) return
          const point = localPoint(e, frame)
          const delta = limit(e.deltaY * (e.deltaMode ? 18 : 1), -220, 220)
          zoom(Math.exp(-delta * 0.002), inside(point) ? point : view)
        }}
        onDoubleClick={(e) => {
          if (healing || pin || cropping || e.button !== 0) return
          if (percent === 100) fitWindow()
          else actualPixels(localPoint(e, frame))
        }}
        onPointerDown={(e) => {
          if ((e.button !== 0 && e.button !== 1) || !image) return
          if (cropping) {
            e.preventDefault()
            session.focus()
            if (e.button !== 1) return
          }
          e.preventDefault()
          const p = localPoint(e, frame)
          if (pin && e.button === 0) {
            if (!inside(p)) return
            const point = toFull(p)
            if (pin.kind === 'light') {
              e.currentTarget.setPointerCapture(e.pointerId)
              positioning.current = { id: e.pointerId, point }
              pin.move(point.x, point.y, false)
            } else pin.move(point.x, point.y, true)
            return
          }
          if (primary && tool === 'hand' && !useOriginal && props.onLayerDrag && props.layers && inside(p)) {
            const layer = hitLayer(props.layers, p.x, p.y, size.w, size.h, crop)
            if (layer) {
              e.currentTarget.setPointerCapture(e.pointerId)
              const at = layerPoint(layer, p, crop)
              layerDrag.current = { id: e.pointerId, offset: { x: at.x - layer.x, y: at.y - layer.y }, layer }
              return
            }
          }
          if (healing && e.button === 0) {
            if (inside(p)) {
              if (painting) {
                e.currentTarget.setPointerCapture(e.pointerId)
                const points = [
                  {
                    x: crop.x + p.x * crop.w,
                    y: crop.y + p.y * crop.h,
                    r: (paintSize * crop.w) / (2 * frame.w),
                  },
                ]
                paint.current = { id: e.pointerId, points }
                props.onPaint?.(points, false)
              } else if (warping) {
                e.currentTarget.setPointerCapture(e.pointerId)
                stroke.current = { id: e.pointerId, last: p, path: [] }
              } else onHeal(crop.x + p.x * crop.w, crop.y + p.y * crop.h, (brush * crop.w) / (2 * frame.w))
            }
            return
          }
          if (view.zoom <= 1 || pan.current) return
          // A click on a face chooses it. Keep capture on that same button
          // while its drag events bubble to the normal pan handler.
          const box = e.target instanceof Element ? e.target.closest('.pt-face-box') : null
          const dragTarget = box ?? e.currentTarget
          dragTarget.setPointerCapture(e.pointerId)
          setPanning(true)
          pan.current = { pointer: e.pointerId, view, point: { x: e.clientX, y: e.clientY } }
          hideCursor()
        }}
        onPointerMove={(e) => {
          if (pin && positioning.current?.id === e.pointerId) {
            const point = toFull(localPoint(e, frame))
            positioning.current.point = point
            pin.move(point.x, point.y, false)
            return
          }
          const move = layerDrag.current
          if (move?.id === e.pointerId) {
            const p = layerPoint(move.layer, localPoint(e, frame), crop)
            move.layer = reuseLayerImage(move.layer, {
              ...move.layer,
              x: limit(p.x - move.offset.x, 0, 1),
              y: limit(p.y - move.offset.y, 0, 1),
            })
            props.onLayerDrag?.(move.layer, false)
            return
          }
          const d = pan.current
          if (d && d.pointer === e.pointerId) {
            setView({
              zoom: d.view.zoom,
              physical: d.view.physical,
              x: limit(d.view.x - (e.clientX - d.point.x) / frame.w, 0, 1),
              y: limit(d.view.y - (e.clientY - d.point.y) / frame.h, 0, 1),
            })
          } else if (healing && cursor.current) {
            const p = localPoint(e, frame)
            const marks = paint.current
            if (marks?.id === e.pointerId && inside(p)) {
              const next = {
                x: crop.x + p.x * crop.w,
                y: crop.y + p.y * crop.h,
                r: (paintSize * crop.w) / (2 * frame.w),
              }
              const last = marks.points[marks.points.length - 1]
              if (
                Math.hypot(((last.x - next.x) * frame.w) / crop.w, ((last.y - next.y) * frame.h) / crop.h) >=
                1
              ) {
                marks.points.push(next)
                props.onPaint?.(marks.points, false)
              }
            }
            const trail = stroke.current
            if (trail?.id === e.pointerId && inside(p)) {
              const dx = p.x - trail.last.x,
                dy = p.y - trail.last.y
              const delta = Math.hypot(dx * frame.w, dy * frame.h)
              if (delta >= Math.max(2, diameter * 0.04)) {
                const n = Math.min(12, Math.ceil(delta / (diameter * 0.16)))
                for (let i = 0; i < n; i++)
                  trail.path.push({
                    x: crop.x + (trail.last.x + (dx * i) / n) * crop.w,
                    y: crop.y + (trail.last.y + (dy * i) / n) * crop.h,
                    r: (diameter * crop.w) / (2 * frame.w),
                    dx: (dx * crop.w) / n,
                    dy: (dy * crop.h) / n,
                  })
                trail.last = p
                props.onWarp(trail.path, false)
              }
            }
            cursor.current.hidden = !inside(p)
            cursor.current.style.left = frame.x + p.x * frame.w + 'px'
            cursor.current.style.top = frame.y + p.y * frame.h + 'px'
          }
        }}
        onPointerLeave={hideCursor}
        onLostPointerCapture={(e) => {
          if (positioning.current?.id === e.pointerId) {
            const { point } = positioning.current
            positioning.current = null
            props.pin?.move(point.x, point.y, true)
          }
          if (layerDrag.current?.id === e.pointerId) {
            props.onLayerDrag?.(layerDrag.current.layer, true)
            layerDrag.current = null
          }
          if (pan.current) setPanning(false)
          pan.current = null
          if (paint.current?.id === e.pointerId) {
            const points = paint.current.points
            paint.current = null
            props.onPaint?.(points, true)
          }
          if (stroke.current?.id === e.pointerId) {
            const path = stroke.current.path
            stroke.current = null
            if (path.length) props.onWarp(path, true)
          }
        }}
      >
        {image && (
          <div className="isv-photo" style={{ width: frame.w, height: frame.h, left: frame.x, top: frame.y }}>
            {pixels ? (
              <PixelTile
                source={pixels}
                shape={useOriginal ? undefined : inspection.shape}
                tile={tile}
                dpr={dpr}
                original={useOriginal ? before : undefined}
                detail={!useOriginal && inspection.region ? { width, height, region: inspection.region } : undefined}
                patch={useOriginal ? originalPatch.patch?.region : undefined}
              />
            ) : (
              <Preview
                image={image}
                surface={surface}
                outputFit={primary && tool === 'hand' && !painting && !useOriginal && !props.pin &&
                  !props.alternative && mode === 'single' && atFit && ratio > 0 ? props.outputFit : undefined}
                atFit={atFit}
                fitGpu={props.fitGpu}
                fitPhoto={primary && !useOriginal && props.onFit && view.zoom === 1 && !view.physical &&
                  ratio <= 1 && inspection.canRefine ? photo : undefined}
                revision={revision}
                crop={isRef ? full : crop}
                layers={!useOriginal && !cropping ? props.layers : undefined}
              />
            )}
            {location && inside(location) && (
              <i
                aria-hidden="true"
                className="isv-pin"
                style={{ left: location.x * 100 + '%', top: location.y * 100 + '%' }}
              />
            )}
            {props.guides && !cropping && <div className="thirds" />}
            {primary && tool === 'hand' && !useOriginal && !painting && !pin && props.faceBoxes && (
              <FaceBoxes layer={props.faceBoxes} crop={crop} frame={frame} pane={pane} />
            )}
            {cropping && <CropFrame session={session} frame={frame} />}
          </div>
        )}
        {isRef ? (
          <button
            type="button"
            className={image ? 'isv-tag' : 'isv-placeholder'}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={onPickReference}
          >
            <ImagePlus size={15} />
            {image ? (inspection.active ? tr('更换参考图 · 预览') : tr('更换参考图')) : tr('选择参考图')}
          </button>
        ) : (
          (mode !== 'single' || originalVisible) && <span className="isv-tag">{tr(label)}</span>
        )}
        {healing && (
          <span
            hidden
            ref={cursor}
            className="isv-cursor"
            style={{ width: brushWidth, height: brushWidth }}
          />
        )}
      </div>
    )
  }

  return (
    <div
      className="isv-viewer"
      data-cropping={cropping}
      data-preview={inspection.active ? undefined : proxy ? quality : 'native'}
      data-limited={!inspection.active && !cropping && inspection.limited ? 'true' : undefined}
      data-inspection={
        inspection.active ? (inspection.failed ? 'error' : inspection.frame ? 'ready' : 'loading') : undefined
      }
      onKeyDown={cropping ? session.keyDown : undefined}
    >
      <div className="isv-viewport" ref={viewport} style={{ gap: divider }}>
        {mode !== 'single' && renderPane('left')}
        {renderPane('right')}
      </div>
      {inspection.active && (
        <div className="isv-options isv-inspection" role="status">
          <span>
            {inspectionLabel(readingOriginal ? originalPatch.error ?? '正在读取原图片段' : inspection.message ?? '')}
            {!inspection.frame || readingOriginal
              ? tr(' · 暂显预览')
              : photo?.edit.detail
                ? tr(' · 不含导出放大')
                : ''}
          </span>
          {(inspection.failed || originalPatch.error) && (
            <button type="button" onClick={originalPatch.error ? originalPatch.retry : inspection.start}>
              {tr('重试')}
            </button>
          )}
          <button
            type="button"
            aria-label={tr('关闭原片检查')}
            title={tr('关闭原片检查 · Esc')}
            onClick={inspection.close}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {props.pin && (
        <div className="isv-options isv-brush isv-hint">
          <span>
            {
              tr({
                light: '在画面上点击或拖动光源',
                focus: '点击要保持清晰的区域',
                white: '点击中性灰区域校正白平衡',
              }[props.pin.kind])
            }
          </span>
          <button type="button" onClick={onCancel} aria-label={tr('结束画布定位')}>
            <X size={15} />
          </button>
        </div>
      )}
      {(tool === 'heal' || warping || painting) && (
        <div className="isv-options isv-brush">
          <label>
            {painting ? tr('选区笔径') : warping ? tr('推拉笔径') : tr('点修笔径')}
            <input
              type="range"
              min={warping ? 25 : 6}
              max={warping || painting ? 360 : 160}
              value={brushWidth}
              onChange={(e) =>
                (painting ? setPaintSize : warping ? setDiameter : setBrush)(Number(e.target.value))
              }
            />
          </label>
          <span>{brushWidth} px</span>
          <button
            type="button"
            title={painting ? tr('结束选区笔刷') : warping ? tr('结束液化') : tr('结束点修')}
            onClick={onCancel}
          >
            <Check size={16} />
          </button>
        </div>
      )}
      {cropping ? (
        <CropControls session={session} filename={filename} dimensions={dimensions} percent={percent} />
      ) : (
        <div className="isv-footer">
          <div className="isv-meta">
            <span title={filename}>{filename}</span>
            <span
              className={props.precisionStatus ? 'isv-precision' : undefined}
              role={props.precisionStatus ? 'group' : undefined}
              tabIndex={props.precisionStatus ? 0 : undefined}
              aria-label={props.precisionStatus ? dimensions + ' · ' + props.precisionStatus : undefined}
              aria-busy={props.precisionPending}
              data-route={props.precisionWarning ? undefined : props.precisionStatus}
              title={props.precisionStatus}
            >
              {dimensions}{props.precisionWarning && ' · ' + props.precisionStatus}
            </span>
          </div>
          <div className="isv-options">
            <button type="button" title={tr('缩小')} onClick={() => zoom(0.8)}>
              <Minus size={15} />
            </button>
            <output>{percent}%</output>
            <button type="button" title={tr('放大')} onClick={() => zoom(1.25)}>
              <Plus size={15} />
            </button>
            <i />
            <button type="button" title={tr('适应窗口')} onClick={fitWindow}>
              <Maximize size={13} />
              {tr('适应')}
            </button>
            <button type="button" title={tr(scaleHint)} onClick={() => actualPixels()}>
              100%
            </button>
            {'photo' in props && (
              <button
                type="button"
                className="isv-check"
                aria-label={tr('原片检查')}
                title={
                  inspection.active
                    ? tr('关闭原片检查 · Esc')
                    : photo
                      ? tr('读取完整原片，按实际像素查看当前编辑与图层')
                      : tr('请结束当前操作，再检查完整原片')
                }
                disabled={!photo || !!props.portraitDraft}
                aria-pressed={inspection.active}
                onClick={() => {
                  if (inspection.active) inspection.close()
                  else {
                    actualPixels()
                    inspection.start()
                  }
                }}
              >
                <ScanSearch size={15} />
                <span>{tr('原片检查')}</span>
              </button>
            )}
            <i />
            <button
              type="button"
              title={tr('按住查看原图')}
              aria-pressed={originalVisible}
              onPointerDown={(e) => {
                if (e.button !== 0) return
                e.currentTarget.setPointerCapture(e.pointerId)
                setPeek(true)
              }}
              onLostPointerCapture={() => setPeek(false)}
              onKeyDown={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  setPeek(true)
                }
              }}
              onKeyUp={() => setPeek(false)}
              onBlur={() => setPeek(false)}
            >
              <Eye size={15} />
              {tr('原图')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
