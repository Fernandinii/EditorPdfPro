import { ColorSpace, Device, Matrix, PDFPage, type Path } from 'mupdf'
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js'
import type { Grid, Cell } from '../structureModel'
import type { Area } from '../model'
import { preprocessScan } from '../wasm/engine'

type Line = Area & { text: string; id: string; ocr?: boolean }
let worker: Worker | undefined
let languages = ''
let idle = 0

async function getWorker(lang: string) {
  clearTimeout(idle)
  if (worker && languages !== lang) {
    await worker.terminate()
    worker = undefined
  }
  if (!worker) {
    const root = location.origin + '/ocr'
    worker = await createWorker(lang, OEM.LSTM_ONLY, {
      workerPath: root + '/worker.min.js',
      corePath: root,
      langPath: root,
      workerBlobURL: false,
      gzip: false,
      cacheMethod: 'none',
      errorHandler: () => {},
    })
    languages = lang
  }
  return worker
}
function sample(pixels: Uint8ClampedArray, width: number, x: number, y: number) {
  const i =
    (Math.max(0, Math.min(width - 1, x)) + Math.max(0, Math.min(pixels.length / 4 / width - 1, y)) * width) *
    4
  return '#' + Array.from(pixels.slice(i, i + 3), (v) => v.toString(16).padStart(2, '0')).join('')
}
const contains = (a: Area, x: number, y: number) => x >= a.x && y >= a.y && x <= a.x + a.w && y <= a.y + a.h
function textured(data: Uint8ClampedArray) {
  let total = 0,
    nonPaper = 0
  for (let i = 0; i < data.length - 4; i += 4 * 173) {
    total++
    if (data[i] + data[i + 1] + data[i + 2] < 612 && Math.abs(data[i + 1] - data[i + 5]) > 2) nonPaper++
  }
  return nonPaper > total * 0.085
}

export async function recognize(
  page: PDFPage,
  lang = 'spa+eng',
  mode = 'auto',
  source?: { blocks: Line[]; images: Area[] },
) {
  if (!['spa', 'eng', 'spa+eng'].includes(lang)) throw Error('Elige español, inglés o ambos idiomas.')
  const [, , w, h] = page.getBounds()
  const scale = Math.min(3.25, Math.sqrt(4500000 / (w * h)), 3600 / Math.max(w, h))
  const pix = page.toPixmap(Matrix.scale(scale, scale), ColorSpace.DeviceRGB, true, false)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  try {
    canvas.width = pix.getWidth()
    canvas.height = pix.getHeight()
    ctx.putImageData(new ImageData(new Uint8ClampedArray(pix.getPixels()), canvas.width, canvas.height), 0, 0)
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  } finally {
    pix.destroy()
  }
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  const photo = mode === 'foto' || (mode === 'auto' && textured(pixels))
  const processed = await preprocessScan(pixels, canvas.width, canvas.height, photo ? 'photo' : 'paper')
  if (processed.length === pixels.length)
    ctx.putImageData(new ImageData(new Uint8ClampedArray(processed), canvas.width, canvas.height), 0, 0)
  const engine = await getWorker(lang)
  try {
    await engine.setParameters({
      tessedit_pageseg_mode: photo ? PSM.SPARSE_TEXT : PSM.AUTO,
      user_defined_dpi: String(Math.round(scale * 72)),
    })
    let result = await engine.recognize(canvas, {}, { blocks: true })
    if (!result.data.text.trim()) {
      await engine.setParameters({ tessedit_pageseg_mode: photo ? PSM.AUTO : PSM.SPARSE_TEXT })
      result = await engine.recognize(canvas, {}, { blocks: true })
    }
    const lines: any[] = []
    for (const block of result.data.blocks || [])
      for (const para of block.paragraphs)
        for (const line of para.lines) {
          const words = line.words.filter((word) => word.text.trim() && word.confidence > (photo ? 38 : 15))
          let group: typeof words = []
          function flush() {
            if (!group.length) return
            const x0 = Math.min(...group.map((word) => word.bbox.x0)),
              x1 = Math.max(...group.map((word) => word.bbox.x1))
            const y0 = Math.min(...group.map((word) => word.bbox.y0)),
              y1 = Math.max(...group.map((word) => word.bbox.y1))
            const text = group.map((word) => word.text.trim()).join(' ')
            const confidence = group.reduce((sum, w) => sum + w.confidence, 0) / group.length
            const _masks = group.map(({ bbox: b }) => [
              (b.x0 - 2) / scale,
              (b.y0 - 2) / scale,
              (b.x1 + 2) / scale,
              (b.y1 + 2) / scale,
            ])
            group = []
            if (x1 <= x0 || y1 <= y0) return
            if (
              photo &&
              (confidence < 63 ||
                (_masks.length === 1 && (y1 - y0) / scale < 5 && confidence < 93) ||
                (text.replace(/[^\p{L}\p{N}]/gu, '').length < 3 && !(/^\d+$/.test(text) && confidence >= 92)))
            )
              return
            const mx = (x0 + x1) / (2 * scale),
              my = (y0 + y1) / (2 * scale)
            if (
              source?.blocks.length &&
              (!source.images.some((a) => contains(a, mx, my)) ||
                source.blocks.some((a) => contains(a, mx, my)))
            )
              return
            const backgroundColor = sample(pixels, canvas.width, x0, y0 - 3)
            const dark = parseInt(backgroundColor.slice(3, 5), 16) < 125
            ctx.font = '100px Arial'
            const size = Math.min(
              ((y1 - y0) * 1.6) / scale,
              ((x1 - x0) * 100) / scale / Math.max(1, ctx.measureText(text).width),
            )
            lines.push({
              id: 'ocr-' + lines.length,
              text,
              ocr: true,
              x: x0 / scale,
              y: Math.max(0, y0 / scale - size * 0.18),
              w: (x1 - x0) / scale + 1,
              h: Math.max((y1 - y0) / scale, size * 1.15),
              angle: 0,
              font: 'Arial',
              size,
              lineHeight: 1.15,
              originalFont: 'OCR',
              color: dark ? '#ffffff' : '#151515',
              bold: false,
              italic: false,
              underline: false,
              strike: false,
              align: 'left',
              letterSpacing: 0,
              backgroundColor,
              _masks,
              _photo: photo,
            })
          }
          for (const word of words) {
            if (group.length && word.bbox.x0 - group.at(-1)!.bbox.x1 > 1.8 * (word.bbox.y1 - word.bbox.y0))
              flush()
            group.push(word)
          }
          flush()
        }
    // Photo textures can look like isolated fragments of small print.
    // Keep numbers and groups of nearby small labels (tables, captions).
    if (photo && lines.length && lines.length < 800) {
      const largest = Math.max(...lines.map((b) => b.size))
      return lines.filter((b) => {
        if (b.size >= Math.min(9, largest * 0.2) || b.text.length > 5 || /\d/.test(b.text)) return true
        return lines.some(
          (other) =>
            other !== b &&
            Math.abs(other.y - b.y) < b.size * 4 &&
            other.x < b.x + b.w + b.size * 6 &&
            b.x < other.x + other.w + b.size * 6,
        )
      })
    }
    return lines
  } finally {
    canvas.width = canvas.height = 1
    idle = window.setTimeout(() => {
      worker?.terminate()
      worker = undefined
    }, 45000)
  }
}

type Segment = { at: number; from: number; to: number }
function borders(page: PDFPage) {
  const horizontal: Segment[] = [],
    vertical: Segment[] = []
  function pathLines(path: Path, _: unknown, m: Matrix) {
    if (horizontal.length + vertical.length > 6000) return
    let a = 0,
      b = 0,
      initialX = 0,
      initialY = 0
    const move = (x: number, y: number) => {
      a = m[0] * x + m[2] * y + m[4]
      b = m[1] * x + m[3] * y + m[5]
    }
    const line = (x: number, y: number) => {
      const u = a,
        v = b
      move(x, y)
      if (Math.abs(u - a) < 1 && Math.abs(v - b) > 7)
        vertical.push({ at: a, from: Math.min(b, v), to: Math.max(b, v) })
      if (Math.abs(v - b) < 1 && Math.abs(u - a) > 14)
        horizontal.push({ at: b, from: Math.min(a, u), to: Math.max(a, u) })
    }
    path.walk({
      moveTo(x, y) {
        move(x, y)
        initialX = x
        initialY = y
      },
      lineTo: line,
      closePath() {
        line(initialX, initialY)
      },
    })
  }
  const device = new Device({ strokePath: pathLines, fillPath: pathLines })
  try {
    page.runPageContents(device, Matrix.identity)
    device.close()
  } finally {
    device.destroy()
  }
  return { horizontal, vertical }
}
function coordinates(values: number[]) {
  const result: number[] = []
  for (const n of values.sort((a, b) => a - b)) if (!result.length || n - result.at(-1)! > 3) result.push(n)
  return result
}
function buildGrid(xs: number[], ys: number[], blocks: Line[], method: string): Grid | undefined {
  const rows = ys.length - 1,
    cols = xs.length - 1
  if (rows < 2 || cols < 2 || rows * cols > 2000) return
  const cells: Cell[] = []
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      cells.push({
        row,
        col,
        rowSpan: 1,
        colSpan: 1,
        x: xs[col],
        y: ys[row],
        w: xs[col + 1] - xs[col],
        h: ys[row + 1] - ys[row],
        text: '',
        ids: [],
      })
    }
  for (const b of blocks) {
    const x = b.x + b.w / 2,
      y = b.y + b.h / 2
    if (x < xs[0] || y < ys[0] || x > xs[cols] || y > ys[rows]) continue
    const c = cells.find((cell) => contains(cell, x, y))
    if (c) {
      c.ids.push(b.id)
      c.text += (c.text ? ' ' : '') + b.text
    }
  }
  if (cells.filter((c) => c.text).length < 3) return
  return {
    id: 'grid-' + xs[0] + '-' + ys[0],
    method,
    x: xs[0],
    y: ys[0],
    w: xs[cols] - xs[0],
    h: ys[rows] - ys[0],
    rows,
    cols,
    cells,
  }
}
export function grids(page: PDFPage, blocks: Line[]) {
  const result: Grid[] = []
  const { horizontal, vertical } = borders(page)
  const groups = new Map<string, Segment[]>()
  for (const h of horizontal) {
    const k = Math.round(h.from / 3) + '/' + Math.round(h.to / 3)
    const list = groups.get(k) ?? []
    list.push(h)
    groups.set(k, list)
  }
  for (const group of groups.values()) {
    const first = group[0],
      ys = coordinates(group.map((h) => h.at))
    if (ys.length < 3) continue
    const xs = coordinates([
      first.from,
      first.to,
      ...vertical
        .filter(
          (v) =>
            v.at >= first.from - 2 && v.at <= first.to + 2 && v.from < ys.at(-1)! - 2 && v.to > ys[0] + 2,
        )
        .map((v) => v.at),
    ])
    const grid = buildGrid(xs, ys, blocks, 'lines')
    if (grid) result.push(grid)
  }
  if (result.length) return result
  // Group repeated horizontal alignments in scanned or borderless tables.
  const rows: Line[][] = []
  for (const b of [...blocks].sort((a, b) => a.y + a.h / 2 - b.y - b.h / 2)) {
    const row = rows.at(-1),
      prev = row?.[0]
    if (row && prev && Math.abs(b.y + b.h / 2 - prev.y - prev.h / 2) < Math.min(b.h, prev.h) * 0.55)
      row.push(b)
    else rows.push([b])
  }
  for (const row of rows) row.sort((a, b) => a.x - b.x)
  for (let i = 0; i < rows.length; i++) {
    const start = rows[i]
    if (start.length < 2) continue
    const candidates = [start]
    while (
      i + 1 < rows.length &&
      rows[i + 1].length === start.length &&
      rows[i + 1].every(
        (b, c) => Math.abs(b.x - start[c].x) < 24 || Math.abs(b.x + b.w - start[c].x - start[c].w) < 24,
      )
    )
      candidates.push(rows[++i])
    if (candidates.length < 3) continue
    const left = start.map((_, c) => Math.min(...candidates.map((row) => row[c].x)))
    const right = start.map((_, c) => Math.max(...candidates.map((row) => row[c].x + row[c].w)))
    if (left.some((x, c) => c > 0 && x <= right[c - 1] + 2)) continue
    const xs = [left[0] - 3, ...left.slice(1).map((x, c) => (x + right[c]) / 2), right.at(-1)! + 3]
    const top = candidates.map((row) => Math.min(...row.map((b) => b.y))),
      bottom = candidates.map((row) => Math.max(...row.map((b) => b.y + b.h)))
    const ys = [top[0] - 3, ...top.slice(1).map((y, r) => (y + bottom[r]) / 2), bottom.at(-1)! + 3]
    const grid = buildGrid(xs, ys, blocks, start[0].ocr ? 'ocr' : 'text')
    if (grid) result.push(grid)
  }
  return result
}
