import './App.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DetectedItem, DetectSession, InventoryRow, InventoryTxn } from './lib/types'
import { getCocoModel } from './lib/coco'
import { closestNamedColor, dominantColorInBox, rgbToHex } from './lib/color'
import { uid } from './lib/id'
import { loadFromStorage, removeFromStorage, saveToStorage } from './lib/storage'
import { downloadText, toCsv } from './lib/export'
import { deleteImageBlob, getImageBlob, putImageBlob } from './lib/idb'

function App() {
  const imgRef = useRef<HTMLImageElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  const [modelState, setModelState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [tab, setTab] = useState<'detect' | 'inventory' | 'ledger' | 'history'>('detect')
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [pickedFile, setPickedFile] = useState<File | null>(null)
  const [currentImageBlobId, setCurrentImageBlobId] = useState<string | null>(null)
  const [detecting, setDetecting] = useState(false)
  const [detections, setDetections] = useState<DetectedItem[]>([])
  const [selectedDetId, setSelectedDetId] = useState<string | null>(null)
  const [inventory, setInventory] = useState<InventoryRow[]>(
    () => loadFromStorage<InventoryRow[]>('inventory', []),
  )
  const [txns, setTxns] = useState<InventoryTxn[]>(
    () => loadFromStorage<InventoryTxn[]>('txns', []),
  )
  const [sessions, setSessions] = useState<DetectSession[]>(
    () => loadFromStorage<DetectSession[]>('sessions', []),
  )

  useEffect(() => {
    saveToStorage('inventory', inventory)
  }, [inventory])

  useEffect(() => {
    saveToStorage('txns', txns)
  }, [txns])

  useEffect(() => {
    saveToStorage('sessions', sessions)
  }, [sessions])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        setModelState('loading')
        await getCocoModel()
        if (!cancelled) setModelState('ready')
      } catch {
        if (!cancelled) setModelState('error')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const suggestionRows = useMemo((): InventoryRow[] => {
    const map = new Map<string, InventoryRow>()
    for (const d of detections) {
      const key = `${d.label}__${d.color.name}__${d.color.hex}`
      const cur = map.get(key)
      if (cur) {
        cur.quantity += 1
      } else {
        map.set(key, {
          id: uid('sug'),
          label: d.label,
          colorName: d.color.name,
          colorHex: d.color.hex,
          quantity: 1,
        })
      }
    }
    return Array.from(map.values()).sort((a, b) => b.quantity - a.quantity)
  }, [detections])

  function mergeIntoInventory(rows: InventoryRow[]) {
    setInventory((prev) => {
      const next = [...prev]
      for (const r of rows) {
        const idx = next.findIndex(
          (x) => x.label === r.label && x.colorHex === r.colorHex && x.colorName === r.colorName,
        )
        if (idx >= 0) {
          next[idx] = { ...next[idx]!, quantity: next[idx]!.quantity + r.quantity }
        } else {
          next.push({ ...r, id: uid('inv') })
        }
      }
      return next.sort((a, b) => b.quantity - a.quantity)
    })
  }

  function applyTxn(input: Omit<InventoryTxn, 'id' | 'ts'>) {
    const txn: InventoryTxn = { id: uid('txn'), ts: Date.now(), ...input }
    setTxns((prev) => [txn, ...prev])
    setInventory((prev) => {
      const next = [...prev]
      const idx = next.findIndex(
        (x) => x.label === txn.label && x.colorHex === txn.colorHex && x.colorName === txn.colorName,
      )
      if (idx >= 0) {
        const row = next[idx]!
        const q = Math.max(0, row.quantity + txn.delta)
        next[idx] = { ...row, quantity: q }
      } else {
        next.push({
          id: uid('inv'),
          label: txn.label,
          colorName: txn.colorName,
          colorHex: txn.colorHex,
          quantity: Math.max(0, txn.delta),
        })
      }
      return next.sort((a, b) => b.quantity - a.quantity)
    })
  }

  function drawOverlay() {
    const img = imgRef.current
    const canvas = canvasRef.current
    if (!img || !canvas) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const rect = img.getBoundingClientRect()
    canvas.width = Math.max(1, Math.floor(rect.width))
    canvas.height = Math.max(1, Math.floor(rect.height))

    ctx.clearRect(0, 0, canvas.width, canvas.height)

    const scaleX = canvas.width / img.naturalWidth
    const scaleY = canvas.height / img.naturalHeight

    for (const d of detections) {
      const x = d.bbox.x * scaleX
      const y = d.bbox.y * scaleY
      const w = d.bbox.width * scaleX
      const h = d.bbox.height * scaleY

      const isSelected = d.id === selectedDetId

      ctx.lineWidth = isSelected ? 3 : 2
      ctx.strokeStyle = d.color.hex
      ctx.strokeRect(x, y, w, h)

      const text = `${d.label} ${(d.score * 100).toFixed(0)}% ${d.color.name}`
      ctx.font = '12px system-ui'
      const padding = 4
      const textW = ctx.measureText(text).width
      const textH = 14

      ctx.fillStyle = isSelected ? 'rgba(2,6,23,0.82)' : 'rgba(0,0,0,0.65)'
      ctx.fillRect(x, Math.max(0, y - textH - padding * 2), textW + padding * 2, textH + padding * 2)

      ctx.fillStyle = '#fff'
      ctx.fillText(text, x + padding, Math.max(12, y - padding - 4))
    }
  }

  useEffect(() => {
    drawOverlay()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detections, imageUrl, selectedDetId])

  async function runDetect() {
    const img = imgRef.current
    if (!img) return
    try {
      setDetecting(true)
      const model = await getCocoModel()
      const preds = await model.detect(img)

      const out: DetectedItem[] = []
      for (const p of preds) {
        if (p.score < 0.55) continue
        if (!p.bbox) continue
        const [x, y, width, height] = p.bbox
        const bbox = { x, y, width, height }

        const rgb = dominantColorInBox(img, bbox)
        const hex = rgbToHex(rgb)
        const name = closestNamedColor(rgb)

        out.push({
          id: uid('det'),
          label: p.class,
          score: p.score,
          bbox,
          color: { rgb, name, hex },
        })
      }

      setDetections(out.sort((a, b) => b.score - a.score))
      setSelectedDetId(null)
    } finally {
      setDetecting(false)
    }
  }

  function onPickFile(file: File | null) {
    if (!file) return
    const url = URL.createObjectURL(file)
    setImageUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev)
      return url
    })
    setPickedFile(file)
    setCurrentImageBlobId(null)
    setDetections([])
    setSelectedDetId(null)
    setTab('detect')
  }

  useEffect(() => {
    return () => {
      if (imageUrl) URL.revokeObjectURL(imageUrl)
    }
  }, [imageUrl])

  function clearCurrentImage() {
    setDetections([])
    setSelectedDetId(null)
    setPickedFile(null)
    setCurrentImageBlobId(null)
    setImageUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev)
      return null
    })
  }

  function hitTestDetections(clientX: number, clientY: number) {
    const img = imgRef.current
    if (!img) return null
    const rect = img.getBoundingClientRect()
    const xIn = clientX - rect.left
    const yIn = clientY - rect.top
    if (xIn < 0 || yIn < 0 || xIn > rect.width || yIn > rect.height) return null

    const xNat = (xIn / rect.width) * img.naturalWidth
    const yNat = (yIn / rect.height) * img.naturalHeight

    for (const d of [...detections].reverse()) {
      const { x, y, width, height } = d.bbox
      if (xNat >= x && xNat <= x + width && yNat >= y && yNat <= y + height) return d.id
    }
    return null
  }

  async function saveSession() {
    const imgId = currentImageBlobId ?? uid('img')
    try {
      if (!currentImageBlobId) {
        const blob = pickedFile
        if (!blob) return
        await putImageBlob(imgId, blob)
      }

      const title = `识别记录 ${new Date().toLocaleString()}`
      const session: DetectSession = {
        id: uid('ses'),
        ts: Date.now(),
        title,
        imageBlobId: imgId,
        detections,
      }
      setSessions((prev) => [session, ...prev])
      setCurrentImageBlobId(imgId)
      setTab('history')
    } catch {
      // ignore
    }
  }

  async function openSession(s: DetectSession) {
    const blob = await getImageBlob(s.imageBlobId)
    if (!blob) return
    const url = URL.createObjectURL(blob)
    setImageUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev)
      return url
    })
    setPickedFile(null)
    setCurrentImageBlobId(s.imageBlobId)
    setDetections(s.detections)
    setSelectedDetId(null)
    setTab('detect')
  }

  async function deleteSession(s: DetectSession) {
    setSessions((prev) => prev.filter((x) => x.id !== s.id))
    await deleteImageBlob(s.imageBlobId)
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brandTitle">拍照库存管理（简历作品）</div>
          <div className="brandSub">
            本地识别（COCO-SSD）+ 手动校正 + 历史记录 + 出入库流水（全前端可跑通）
          </div>
        </div>

        <div className="status">
          <div className="tabs">
            <button className={`tab ${tab === 'detect' ? 'tab-active' : ''}`} onClick={() => setTab('detect')}>
              识别
            </button>
            <button className={`tab ${tab === 'inventory' ? 'tab-active' : ''}`} onClick={() => setTab('inventory')}>
              库存
            </button>
            <button className={`tab ${tab === 'ledger' ? 'tab-active' : ''}`} onClick={() => setTab('ledger')}>
              流水
            </button>
            <button className={`tab ${tab === 'history' ? 'tab-active' : ''}`} onClick={() => setTab('history')}>
              历史
            </button>
          </div>
          <span className={`pill pill-${modelState}`}>
            模型：{modelState === 'ready' ? '就绪' : modelState === 'loading' ? '加载中' : modelState}
          </span>
          <span className={`pill ${detecting ? 'pill-loading' : 'pill-ok'}`}>
            {detecting ? '识别中…' : '待识别'}
          </span>
        </div>
      </header>

      <main className={tab === 'detect' ? 'grid' : 'single'}>
        {tab === 'detect' ? (
          <>
            <section className="panel">
              <div className="panelTitle">拍照 / 上传</div>
              <div className="panelBody">
                <div className="controls">
                  <label className="btn">
                    选择图片
                    <input
                      className="file"
                      type="file"
                      accept="image/*"
                      onChange={(e) => onPickFile(e.target.files?.[0] ?? null)}
                    />
                  </label>

                  <label className="btn btn-primary">
                    拍照（手机更好用）
                    <input
                      className="file"
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={(e) => onPickFile(e.target.files?.[0] ?? null)}
                    />
                  </label>

                  <button
                    className="btn btn-ghost"
                    disabled={!imageUrl || modelState !== 'ready' || detecting}
                    onClick={runDetect}
                  >
                    开始识别
                  </button>

                  <button className="btn btn-danger" disabled={!imageUrl && detections.length === 0} onClick={clearCurrentImage}>
                    清空图片
                  </button>

                  <button className="btn" disabled={!imageUrl || detections.length === 0} onClick={saveSession}>
                    保存为历史记录
                  </button>
                </div>

                <div className="viewer">
                  {!imageUrl ? (
                    <div className="empty">
                      <div className="emptyTitle">还没有图片</div>
                      <div className="emptySub">选择一张照片，或在手机上直接拍照上传。</div>
                    </div>
                  ) : (
                    <div
                      className="stage stage-clickable"
                      onClick={(e) => {
                        const id = hitTestDetections(e.clientX, e.clientY)
                        setSelectedDetId(id)
                      }}
                    >
                      <img
                        ref={imgRef}
                        className="photo"
                        src={imageUrl}
                        alt="uploaded"
                        onLoad={() => {
                          setTimeout(() => {
                            drawOverlay()
                          }, 0)
                        }}
                      />
                      <canvas ref={canvasRef} className="overlay" />
                    </div>
                  )}
                </div>

                <div className="panelTitle2">手动校正（点框选中 / 可编辑）</div>
                {detections.length === 0 ? (
                  <div className="hint">识别后会在这里显示检测结果，支持改类别/改颜色/删除。</div>
                ) : (
                  <div className="tableWrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th style={{ width: 160 }}>类别</th>
                          <th>颜色</th>
                          <th style={{ width: 90 }}>置信度</th>
                          <th style={{ width: 120 }} />
                        </tr>
                      </thead>
                      <tbody>
                        {detections.map((d) => (
                          <tr key={d.id} className={d.id === selectedDetId ? 'row-selected' : ''}>
                            <td>
                              <input
                                className="input"
                                value={d.label}
                                onFocus={() => setSelectedDetId(d.id)}
                                onChange={(e) =>
                                  setDetections((prev) =>
                                    prev.map((x) => (x.id === d.id ? { ...x, label: e.target.value } : x)),
                                  )
                                }
                              />
                            </td>
                            <td>
                              <div className="colorCell">
                                <span className="colorSwatch" style={{ background: d.color.hex }} />
                                <input
                                  className="input"
                                  value={d.color.name}
                                  onFocus={() => setSelectedDetId(d.id)}
                                  onChange={(e) =>
                                    setDetections((prev) =>
                                      prev.map((x) =>
                                        x.id === d.id ? { ...x, color: { ...x.color, name: e.target.value } } : x,
                                      ),
                                    )
                                  }
                                />
                                <input
                                  className="input input-hex"
                                  value={d.color.hex}
                                  onFocus={() => setSelectedDetId(d.id)}
                                  onChange={(e) =>
                                    setDetections((prev) =>
                                      prev.map((x) =>
                                        x.id === d.id ? { ...x, color: { ...x.color, hex: e.target.value } } : x,
                                      ),
                                    )
                                  }
                                />
                              </div>
                            </td>
                            <td>{(d.score * 100).toFixed(0)}%</td>
                            <td style={{ textAlign: 'right' }}>
                              <button
                                className="btn btn-danger"
                                onClick={() => {
                                  setDetections((prev) => prev.filter((x) => x.id !== d.id))
                                  setSelectedDetId((cur) => (cur === d.id ? null : cur))
                                }}
                              >
                                删除框
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="panelTitle2">识别建议（可一键加入库存）</div>
                {suggestionRows.length === 0 ? (
                  <div className="hint">识别后会在这里生成按“类别 + 颜色”汇总的数量。</div>
                ) : (
                  <div className="suggestions">
                    <div className="suggestBar">
                      <button className="btn btn-primary" onClick={() => mergeIntoInventory(suggestionRows)}>
                        一键加入库存
                      </button>
                      <div className="hint">提示：数量来自检测框计数，复杂场景建议先在“手动校正”里删掉误检。</div>
                    </div>

                    <div className="tableWrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>物品种类</th>
                            <th>颜色</th>
                            <th>数量</th>
                          </tr>
                        </thead>
                        <tbody>
                          {suggestionRows.map((r) => (
                            <tr key={r.id}>
                              <td>{r.label}</td>
                              <td>
                                <span className="colorSwatch" style={{ background: r.colorHex }} />
                                {r.colorName}（{r.colorHex}）
                              </td>
                              <td>{r.quantity}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panelTitle">库存（快速入库 / 出库）</div>
              <div className="panelBody">
                <div className="controls">
                  <button className="btn btn-ghost" disabled={inventory.length === 0} onClick={() => setInventory([])}>
                    清空库存
                  </button>
                  <button
                    className="btn btn-primary"
                    disabled={inventory.length === 0}
                    onClick={() => downloadText('inventory.csv', toCsv(inventory), 'text/csv')}
                  >
                    导出 CSV
                  </button>
                  <button
                    className="btn"
                    disabled={inventory.length === 0}
                    onClick={() => downloadText('inventory.json', JSON.stringify(inventory, null, 2), 'application/json')}
                  >
                    导出 JSON
                  </button>
                </div>

                {inventory.length === 0 ? (
                  <div className="hint">库存为空。你可以先识别一张图片，然后“一键加入库存”。</div>
                ) : (
                  <div className="tableWrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th style={{ width: '32%' }}>物品种类</th>
                          <th>颜色</th>
                          <th style={{ width: 120 }}>数量</th>
                          <th style={{ width: 210 }} />
                        </tr>
                      </thead>
                      <tbody>
                        {inventory.map((r) => (
                          <tr key={r.id}>
                            <td>
                              <input
                                className="input"
                                value={r.label}
                                onChange={(e) =>
                                  setInventory((prev) =>
                                    prev.map((x) => (x.id === r.id ? { ...x, label: e.target.value } : x)),
                                  )
                                }
                              />
                            </td>
                            <td>
                              <div className="colorCell">
                                <span className="colorSwatch" style={{ background: r.colorHex }} />
                                <input
                                  className="input"
                                  value={r.colorName}
                                  onChange={(e) =>
                                    setInventory((prev) =>
                                      prev.map((x) => (x.id === r.id ? { ...x, colorName: e.target.value } : x)),
                                    )
                                  }
                                />
                                <input
                                  className="input input-hex"
                                  value={r.colorHex}
                                  onChange={(e) =>
                                    setInventory((prev) =>
                                      prev.map((x) => (x.id === r.id ? { ...x, colorHex: e.target.value } : x)),
                                    )
                                  }
                                />
                              </div>
                            </td>
                            <td>
                              <input
                                className="input"
                                type="number"
                                min={0}
                                value={r.quantity}
                                onChange={(e) => {
                                  const q = Number(e.target.value)
                                  setInventory((prev) =>
                                    prev.map((x) =>
                                      x.id === r.id ? { ...x, quantity: Number.isFinite(q) ? q : x.quantity } : x,
                                    ),
                                  )
                                }}
                              />
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <div className="rowActions">
                                <button
                                  className="btn btn-primary"
                                  onClick={() => {
                                    const raw = window.prompt('入库数量', '1')
                                    const qty = Number(raw)
                                    if (!Number.isFinite(qty) || qty <= 0) return
                                    const note = window.prompt('备注（可选）', '') ?? ''
                                    applyTxn({
                                      type: 'in',
                                      label: r.label,
                                      colorName: r.colorName,
                                      colorHex: r.colorHex,
                                      delta: Math.floor(qty),
                                      note: note || undefined,
                                    })
                                    setTab('ledger')
                                  }}
                                >
                                  入库
                                </button>
                                <button
                                  className="btn btn-danger"
                                  onClick={() => {
                                    const raw = window.prompt('出库数量', '1')
                                    const qty = Number(raw)
                                    if (!Number.isFinite(qty) || qty <= 0) return
                                    const note = window.prompt('备注（可选）', '') ?? ''
                                    applyTxn({
                                      type: 'out',
                                      label: r.label,
                                      colorName: r.colorName,
                                      colorHex: r.colorHex,
                                      delta: -Math.floor(qty),
                                      note: note || undefined,
                                    })
                                    setTab('ledger')
                                  }}
                                >
                                  出库
                                </button>
                                <button className="btn btn-ghost" onClick={() => setInventory((prev) => prev.filter((x) => x.id !== r.id))}>
                                  删除
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          </>
        ) : tab === 'inventory' ? (
          <section className="panel">
            <div className="panelTitle">库存（全量）</div>
            <div className="panelBody">
              <div className="controls">
                <button className="btn btn-ghost" disabled={inventory.length === 0} onClick={() => setInventory([])}>
                  清空库存
                </button>
                <button
                  className="btn btn-primary"
                  disabled={inventory.length === 0}
                  onClick={() => downloadText('inventory.csv', toCsv(inventory), 'text/csv')}
                >
                  导出 CSV
                </button>
                <button
                  className="btn"
                  disabled={inventory.length === 0}
                  onClick={() => downloadText('inventory.json', JSON.stringify(inventory, null, 2), 'application/json')}
                >
                  导出 JSON
                </button>
              </div>

              {inventory.length === 0 ? (
                <div className="hint">库存为空。</div>
              ) : (
                <div className="tableWrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th style={{ width: '40%' }}>物品种类</th>
                        <th>颜色</th>
                        <th style={{ width: 120 }}>数量</th>
                        <th style={{ width: 210 }} />
                      </tr>
                    </thead>
                    <tbody>
                      {inventory.map((r) => (
                        <tr key={r.id}>
                          <td>
                            <input
                              className="input"
                              value={r.label}
                              onChange={(e) =>
                                setInventory((prev) =>
                                  prev.map((x) => (x.id === r.id ? { ...x, label: e.target.value } : x)),
                                )
                              }
                            />
                          </td>
                          <td>
                            <div className="colorCell">
                              <span className="colorSwatch" style={{ background: r.colorHex }} />
                              <input
                                className="input"
                                value={r.colorName}
                                onChange={(e) =>
                                  setInventory((prev) =>
                                    prev.map((x) => (x.id === r.id ? { ...x, colorName: e.target.value } : x)),
                                  )
                                }
                              />
                              <input
                                className="input input-hex"
                                value={r.colorHex}
                                onChange={(e) =>
                                  setInventory((prev) =>
                                    prev.map((x) => (x.id === r.id ? { ...x, colorHex: e.target.value } : x)),
                                  )
                                }
                              />
                            </div>
                          </td>
                          <td>
                            <input
                              className="input"
                              type="number"
                              min={0}
                              value={r.quantity}
                              onChange={(e) => {
                                const q = Number(e.target.value)
                                setInventory((prev) =>
                                  prev.map((x) =>
                                    x.id === r.id ? { ...x, quantity: Number.isFinite(q) ? q : x.quantity } : x,
                                  ),
                                )
                              }}
                            />
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div className="rowActions">
                              <button
                                className="btn btn-primary"
                                onClick={() => {
                                  const raw = window.prompt('入库数量', '1')
                                  const qty = Number(raw)
                                  if (!Number.isFinite(qty) || qty <= 0) return
                                  const note = window.prompt('备注（可选）', '') ?? ''
                                  applyTxn({
                                    type: 'in',
                                    label: r.label,
                                    colorName: r.colorName,
                                    colorHex: r.colorHex,
                                    delta: Math.floor(qty),
                                    note: note || undefined,
                                  })
                                  setTab('ledger')
                                }}
                              >
                                入库
                              </button>
                              <button
                                className="btn btn-danger"
                                onClick={() => {
                                  const raw = window.prompt('出库数量', '1')
                                  const qty = Number(raw)
                                  if (!Number.isFinite(qty) || qty <= 0) return
                                  const note = window.prompt('备注（可选）', '') ?? ''
                                  applyTxn({
                                    type: 'out',
                                    label: r.label,
                                    colorName: r.colorName,
                                    colorHex: r.colorHex,
                                    delta: -Math.floor(qty),
                                    note: note || undefined,
                                  })
                                  setTab('ledger')
                                }}
                              >
                                出库
                              </button>
                              <button className="btn btn-ghost" onClick={() => setInventory((prev) => prev.filter((x) => x.id !== r.id))}>
                                删除
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        ) : tab === 'ledger' ? (
          <section className="panel">
            <div className="panelTitle">出入库流水（可追溯）</div>
            <div className="panelBody">
              <div className="controls">
                <button
                  className="btn btn-danger"
                  disabled={txns.length === 0}
                  onClick={() => {
                    setTxns([])
                    removeFromStorage('txns')
                  }}
                >
                  清空流水
                </button>
                <button
                  className="btn"
                  disabled={txns.length === 0}
                  onClick={() => downloadText('ledger.json', JSON.stringify(txns, null, 2), 'application/json')}
                >
                  导出 JSON
                </button>
              </div>

              {txns.length === 0 ? (
                <div className="hint">暂无流水。你可以在库存表里点“入库/出库”生成记录。</div>
              ) : (
                <div className="tableWrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th style={{ width: 180 }}>时间</th>
                        <th style={{ width: 80 }}>类型</th>
                        <th>物品</th>
                        <th style={{ width: 120 }}>变动</th>
                        <th>备注</th>
                      </tr>
                    </thead>
                    <tbody>
                      {txns.map((t) => (
                        <tr key={t.id}>
                          <td>{new Date(t.ts).toLocaleString()}</td>
                          <td>{t.type === 'in' ? '入库' : t.type === 'out' ? '出库' : '调整'}</td>
                          <td>
                            {t.label} / {t.colorName}（{t.colorHex}）
                          </td>
                          <td className={t.delta >= 0 ? 'delta-plus' : 'delta-minus'}>
                            {t.delta >= 0 ? `+${t.delta}` : t.delta}
                          </td>
                          <td>{t.note ?? ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        ) : (
          <section className="panel">
            <div className="panelTitle">历史识别记录</div>
            <div className="panelBody">
              <div className="controls">
                <button
                  className="btn btn-danger"
                  disabled={sessions.length === 0}
                  onClick={async () => {
                    for (const s of sessions) await deleteImageBlob(s.imageBlobId)
                    setSessions([])
                    removeFromStorage('sessions')
                  }}
                >
                  清空历史
                </button>
                <button
                  className="btn"
                  disabled={sessions.length === 0}
                  onClick={() => downloadText('sessions.json', JSON.stringify(sessions, null, 2), 'application/json')}
                >
                  导出 JSON
                </button>
              </div>

              {sessions.length === 0 ? (
                <div className="hint">暂无历史记录。在“识别”页识别后点“保存为历史记录”。</div>
              ) : (
                <div className="tableWrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th style={{ width: 200 }}>时间</th>
                        <th>标题</th>
                        <th style={{ width: 120 }}>检测数</th>
                        <th style={{ width: 260 }} />
                      </tr>
                    </thead>
                    <tbody>
                      {sessions.map((s) => (
                        <tr key={s.id}>
                          <td>{new Date(s.ts).toLocaleString()}</td>
                          <td>{s.title}</td>
                          <td>{s.detections.length}</td>
                          <td style={{ textAlign: 'right' }}>
                            <div className="rowActions">
                              <button className="btn btn-primary" onClick={() => openSession(s)}>
                                打开
                              </button>
                              <button
                                className="btn"
                                onClick={() => {
                                  // merge session detections into inventory
                                  const map = new Map<string, InventoryRow>()
                                  for (const d of s.detections) {
                                    const key = `${d.label}__${d.color.name}__${d.color.hex}`
                                    const cur = map.get(key)
                                    if (cur) cur.quantity += 1
                                    else
                                      map.set(key, {
                                        id: uid('sug'),
                                        label: d.label,
                                        colorName: d.color.name,
                                        colorHex: d.color.hex,
                                        quantity: 1,
                                      })
                                  }
                                  mergeIntoInventory(Array.from(map.values()))
                                  setTab('inventory')
                                }}
                              >
                                加入库存
                              </button>
                              <button className="btn btn-danger" onClick={() => deleteSession(s)}>
                                删除
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}
      </main>

      <footer className="footer">
        <div className="hint">
          备注：识别在浏览器本地运行，不上传图片；历史图片用 IndexedDB 保存。COCO-SSD 为通用模型，业务场景可扩展为自定义分类或接入后端识别服务。
        </div>
      </footer>
    </div>
  )
}

export default App
