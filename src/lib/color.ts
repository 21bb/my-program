import type { BBox, Rgb } from './types'

function clampInt(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, Math.round(n)))
}

export function rgbToHex(rgb: Rgb) {
  const r = clampInt(rgb.r, 0, 255).toString(16).padStart(2, '0')
  const g = clampInt(rgb.g, 0, 255).toString(16).padStart(2, '0')
  const b = clampInt(rgb.b, 0, 255).toString(16).padStart(2, '0')
  return `#${r}${g}${b}`
}

function distance(a: Rgb, b: Rgb) {
  const dr = a.r - b.r
  const dg = a.g - b.g
  const db = a.b - b.b
  return dr * dr + dg * dg + db * db
}

const NAMED_COLORS: Array<{ name: string; rgb: Rgb }> = [
  { name: '黑', rgb: { r: 20, g: 20, b: 20 } },
  { name: '白', rgb: { r: 245, g: 245, b: 245 } },
  { name: '灰', rgb: { r: 140, g: 140, b: 140 } },
  { name: '红', rgb: { r: 220, g: 40, b: 40 } },
  { name: '橙', rgb: { r: 235, g: 140, b: 40 } },
  { name: '黄', rgb: { r: 235, g: 210, b: 40 } },
  { name: '绿', rgb: { r: 60, g: 180, b: 90 } },
  { name: '青', rgb: { r: 60, g: 200, b: 200 } },
  { name: '蓝', rgb: { r: 60, g: 120, b: 230 } },
  { name: '紫', rgb: { r: 150, g: 90, b: 220 } },
  { name: '粉', rgb: { r: 240, g: 140, b: 190 } },
  { name: '棕', rgb: { r: 140, g: 90, b: 60 } },
]

export function closestNamedColor(rgb: Rgb) {
  let best = NAMED_COLORS[0]!
  let bestD = Number.POSITIVE_INFINITY
  for (const c of NAMED_COLORS) {
    const d = distance(rgb, c.rgb)
    if (d < bestD) {
      bestD = d
      best = c
    }
  }
  return best.name
}

export function dominantColorInBox(img: HTMLImageElement, bbox: BBox): Rgb {
  const canvas = document.createElement('canvas')

  const naturalW = img.naturalWidth || img.width
  const naturalH = img.naturalHeight || img.height

  const x = Math.max(0, Math.floor(bbox.x))
  const y = Math.max(0, Math.floor(bbox.y))
  const w = Math.max(1, Math.floor(bbox.width))
  const h = Math.max(1, Math.floor(bbox.height))

  const cropW = Math.min(w, naturalW - x)
  const cropH = Math.min(h, naturalH - y)

  const sampleW = Math.min(64, cropW)
  const sampleH = Math.min(64, cropH)

  canvas.width = sampleW
  canvas.height = sampleH

  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return { r: 127, g: 127, b: 127 }

  ctx.drawImage(img, x, y, cropW, cropH, 0, 0, sampleW, sampleH)
  const { data } = ctx.getImageData(0, 0, sampleW, sampleH)

  let r = 0
  let g = 0
  let b = 0
  let count = 0

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] ?? 255
    if (a < 16) continue
    const rr = data[i] ?? 0
    const gg = data[i + 1] ?? 0
    const bb = data[i + 2] ?? 0
    r += rr
    g += gg
    b += bb
    count++
  }

  if (count === 0) return { r: 127, g: 127, b: 127 }
  return { r: r / count, g: g / count, b: b / count }
}

