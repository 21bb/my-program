import type { InventoryRow } from './types'

function escapeCsvCell(v: string) {
  if (/[",\n]/.test(v)) return `"${v.replaceAll('"', '""')}"`
  return v
}

export function toCsv(rows: InventoryRow[]) {
  const header = ['物品种类', '颜色', '颜色HEX', '数量']
  const lines = [header.join(',')]
  for (const r of rows) {
    lines.push(
      [
        escapeCsvCell(r.label),
        escapeCsvCell(r.colorName),
        escapeCsvCell(r.colorHex),
        String(r.quantity),
      ].join(','),
    )
  }
  return lines.join('\n')
}

export function downloadText(filename: string, text: string, mime = 'text/plain') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

