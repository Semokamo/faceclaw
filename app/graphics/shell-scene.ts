import { encodePresentation } from "./presentation-wire"
import { GrayImage, type PlacedImage } from './image'
import type { Plane } from './plane'

/** The largest image the glasses take, and its header. */
const MAX_SURFACE_BYTES = 65536
const SURFACE_HEADER_BYTES = 5
const MAX_SURFACE_BANDS = 4
/**
 * A band of a split surface uses its key plus this per band. Keep in sync with
 * SHELL_KEY_LIMIT in ui/layers.ts, below which every shell key is allocated.
 */
const SHELL_KEY_BAND_STRIDE = 16384

/**
 * Crop one independently owned, opaque shell surface; never split it into
 * tiles. A fractional rect (TTF-measured layout) widens to the whole pixels it
 * touches, since a fractional row stride overruns the crop's buffer.
 */
export function shellCrop(image: GrayImage, x: number, y: number, width: number, height: number, key: number): Plane {
  const right = Math.ceil(x + width), bottom = Math.ceil(y + height)
  x = Math.floor(x); y = Math.floor(y); width = right - x; height = bottom - y
  const baked = image.withDrawsBaked(false), crop = new GrayImage(width, height, 0)
  for (let row = 0; row < height; row++) crop.pixels.set(baked.pixels.subarray((y + row) * image.width + x, (y + row) * image.width + x + width), row * width)
  image.copyPresentationsInto(crop, -x, -y)
  return { image: crop, x, y, shellKey: key }
}

/**
 * Shared Kotlin receives original 8-bit pixels and quantizes once, before
 * composing. `screenDepth` is the whole display's stereo depth (geometry.ts
 * uiDepth), trailing the layers.
 */
export function encodeShellScene(planes: readonly Plane[], screenDepth = 0): Uint8Array {
  const layers: { image: GrayImage; x: number; y: number; key: number; depth: number; dim: number; selections: Uint8Array[] }[] = []
  for (const plane of planes) {
    const image = plane.image.withDrawsBaked(false)
    let left = image.width, top = image.height, right = -1, bottom = -1
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      if (image.pixels[y * image.width + x] === 0) continue
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y)
    }
    if (right < left) continue
    const w = right - left + 1, h = bottom - top + 1
    const selections = plane.image.draws
      .filter((d): d is PlacedImage => d.kind === "image" && !!d.presentation)
      .map(d => encodePresentation({ ...d, x: d.x + plane.x, y: d.y + plane.y,
        presentation: { ...d.presentation!, depth: d.presentation!.depth + (plane.depth ?? 0) } }))
    // One glasses image holds at most 64 KiB: a taller surface (a big dialog in
    // the taller window) goes as horizontal bands, each under its own key.
    const bandRows = Math.max(1, Math.floor((MAX_SURFACE_BYTES - SURFACE_HEADER_BYTES) / Math.ceil(w / 2)))
    // Selections (menu highlights) go with the last band: each band is opaque and is drawn
    // after the ones above it, so one attached to an earlier band was covered where it
    // reached into a later one (a dialog's bottom menu rows lost their highlight).
    const bandCount = Math.ceil(h / bandRows)
    for (let band = 0, bandTop = 0; bandTop < h; band++, bandTop += bandRows) {
      if (band >= MAX_SURFACE_BANDS) throw new Error(`Shell surface ${plane.shellKey} is too large (${w}×${h})`)
      const rows = Math.min(bandRows, h - bandTop)
      const cropped = shellCrop(image, left, top + bandTop, w, rows, plane.shellKey!)
      layers.push({ depth: plane.depth ?? 0, selections: band === bandCount - 1 ? selections : [], image: cropped.image, x: plane.x + left, y: plane.y + top + bandTop,
        key: plane.shellKey! + band * SHELL_KEY_BAND_STRIDE, dim: Math.round((plane.dimUnderneath ?? 1) * 256) })
    }
  }
  const result = new Uint8Array(4 + layers.reduce((n, l) => n + 16 + l.image.pixels.length + l.selections.reduce((sum, b) => sum + b.length, 0), 0))
  const view = new DataView(result.buffer); let p = 0
  const word = (n: number) => { view.setUint16(p, n, true); p += 2 }
  word(layers.length)
  for (const l of layers) { word(l.key); word(l.x); word(l.y); word(l.image.width); word(l.image.height); word(l.dim); word(l.selections.length); word(l.depth); result.set(l.image.pixels, p); p += l.image.pixels.length; for (const selection of l.selections) { result.set(selection, p); p += selection.length } }
  word(screenDepth)
  return result
}
