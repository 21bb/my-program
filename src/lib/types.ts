export type Rgb = { r: number; g: number; b: number }

export type BBox = {
  x: number
  y: number
  width: number
  height: number
}

export type DetectedItem = {
  id: string
  label: string
  score: number
  bbox: BBox
  color: {
    rgb: Rgb
    name: string
    hex: string
  }
}

export type InventoryRow = {
  id: string
  label: string
  colorName: string
  colorHex: string
  quantity: number
}

export type InventoryTxnType = 'in' | 'out' | 'adjust'

export type InventoryTxn = {
  id: string
  ts: number
  type: InventoryTxnType
  label: string
  colorName: string
  colorHex: string
  delta: number
  note?: string
}

export type DetectSession = {
  id: string
  ts: number
  title: string
  imageBlobId: string
  detections: DetectedItem[]
}

