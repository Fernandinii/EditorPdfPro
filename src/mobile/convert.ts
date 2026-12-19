import { ColorSpace, DrawDevice, Matrix, PDFDocument, Pixmap, type PDFPage, type Rect } from 'mupdf'
import type { Area } from '../model'
import { Archive, ExcelWriter, WordWriter, type Section, type TextLine } from './convertOffice'

const mime = {
  txt: 'text/plain; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

type Block = Area & TextLine & { id: string; angle?: number; ocr?: boolean }
type Grid = Area & {
  rows: number
  cols: number
  cells: { row: number; col: number; text: string; ids?: string[] }[]
}
type Hooks = {
  password?: string
  ocr?: (page: PDFPage, index: number) => Promise<Block[]>
  grids?: (page: PDFPage, blocks: Block[]) => Grid[] | Promise<Grid[]>
}
type Request = {
  format: Exclude<keyof typeof mime, 'zip'>
  range?: string
  dpi?: number
  wordView?: string
  pages?: { ocr?: string }[]
  content?: Block[][]
}

/** Match the desktop page syntax, keeping only the first mention of each page. */
export function selection(range: string, count: number) {
  if (!range.trim()) return Array.from({ length: count }, (_, i) => i)
  const pages = new Set<number>()
  for (const group of range.split(',')) {
    const match = group.match(/^\s*(\d{1,10})(?:\s*[-–—]\s*(\d{1,10}))?\s*$/)
    if (!match) throw Error('Rango de páginas incorrecto. Prueba con 1-3,5.')
    const first = Number(match[1]),
      last = Number(match[2] || match[1])
    if (first < 1 || last > count || first > last)
      throw Error(`Usa páginas del 1 al ${count} e intervalos en orden ascendente.`)
    for (let n = first; n <= last; n++) pages.add(n - 1)
  }
  return [...pages]
}

function pageArea(page: PDFPage): Area {
  const [x, y, x1, y1] = page.getBounds()
  return { x, y, w: x1 - x, h: y1 - y }
}

/** A cropped pixmap avoids allocating the entire page for each small Word illustration. */
function render(page: PDFPage, area: Area, dpi: number, jpg = false) {
  const { x, y, w, h } = area
  const scale = Math.min(dpi / 72, 10000 / Math.max(w, h), Math.sqrt(32_000_000 / (w * h)))
  if (!Number.isFinite(scale) || scale <= 0) throw Error('La página tiene dimensiones inválidas.')
  const bounds: Rect = [0, 0, Math.ceil(w * scale), Math.ceil(h * scale)]
  const pix = new Pixmap(ColorSpace.DeviceRGB, bounds, false)
  try {
    pix.clear(255)
    pix.setResolution(Math.round(scale * 72), Math.round(scale * 72))
    const device = new DrawDevice(Matrix.identity, pix)
    try {
      page.run(device, [scale, 0, 0, scale, -x * scale, -y * scale])
      device.close()
    } finally {
      device.destroy()
    }
    return jpg ? pix.asJPEG(94) : pix.asPNG()
  } finally {
    pix.destroy()
  }
}

function picture(page: PDFPage, area: Area, dpi: number) {
  return { kind: 'image' as const, width: area.w, height: area.h, png: render(page, area, dpi) }
}

type ExtractedBlock = {
  type: string
  bbox: Area
  lines?: { text: string; bbox: Area; font?: { size: number; weight: string; style: string } }[]
}

function extract(page: PDFPage, current: Block[]) {
  const text = page.toStructuredText('preserve-images')
  const frame = pageArea(page)
  const images: Area[] = []
  const blocks = [...current]
  const seen = new Set<string>()
  try {
    const parsed: { blocks: ExtractedBlock[] } = JSON.parse(text.asJSON())
    for (const block of parsed.blocks) {
      if (block.type === 'image') {
        const box = block.bbox
        const x = Math.max(box.x, frame.x),
          y = Math.max(box.y, frame.y)
        const w = Math.min(box.x + box.w, frame.x + frame.w) - x
        const h = Math.min(box.y + box.h, frame.y + frame.h) - y
        const key = [x, y, w, h].join(',')
        if (Math.min(w, h) < 2 || seen.has(key)) continue
        seen.add(key)
        images.push({ x, y, w, h })
      } else if (!current.length) {
        for (const line of block.lines || []) {
          if (line.text.trim())
            blocks.push({
              ...line.bbox,
              id: 'extracted' + blocks.length,
              text: line.text,
              size: line.font?.size || 11,
              bold: line.font?.weight === 'bold',
              italic: line.font?.style === 'italic',
            })
        }
      }
    }
  } finally {
    text.destroy()
  }
  return { images, blocks, frame }
}

function inside(box: Area, line: Area) {
  const x = line.x + line.w / 2,
    y = line.y + line.h / 2
  return x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h
}

function overlap(a: Area, b: Area) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

function fields(page: PDFPage) {
  const rows: string[][] = []
  const names = new Set<string>()
  const widgets = page.getWidgets()
  try {
    for (const field of widgets) {
      const name = field.getName()
      if (
        names.has(name) ||
        field.isPushButton() ||
        field.isPassword() ||
        field.getFieldType() === 'signature'
      )
        continue
      names.add(name)
      const value = field.getValue() || ''
      rows.push([
        field.getLabel() || name,
        field.isCheckbox() ? (value && value !== 'Off' ? 'Sí' : 'No') : value,
      ])
    }
  } finally {
    for (const field of widgets) field.destroy()
  }
  if (rows.length) rows.unshift(['Campo', 'Valor'])
  return rows
}

function insertAtHeight<T extends { y: number }>(list: T[], item: T) {
  const pos = list.findIndex((existing) => existing.y > item.y)
  list.splice(pos < 0 ? list.length : pos, 0, item)
}

async function sections(page: PDFPage, index: number, req: Request, hooks: Hooks): Promise<Section[]> {
  const { blocks, images, frame } = extract(page, req.content?.[index] || [])
  const pageSize = frame.w * frame.h
  const coverage = images.reduce((sum, box) => sum + box.w * box.h, 0) / pageSize
  if (hooks.ocr && !req.pages?.[index]?.ocr && (!blocks.length || coverage >= 0.25)) {
    const lines = await hooks.ocr(page, index)
    const original = [...blocks]
    for (const line of lines) {
      if (!line.text.trim()) continue
      if (
        original.length &&
        (!images.some((box) => inside(box, line)) || original.some((b) => overlap(b, line)))
      )
        continue
      insertAtHeight(blocks, line)
    }
  }
  const grids = (await hooks.grids?.(page, blocks)) || []
  const tableOf = new Map<string, Grid>()
  const selected: Grid[] = []
  for (const grid of grids) {
    if (
      !grid.cells.some((c) => c.text) ||
      grid.rows * grid.cols > 4096 ||
      selected.some((t) => overlap(t, grid))
    )
      continue
    selected.push(grid)
    for (const cell of grid.cells) for (const id of cell.ids || []) tableOf.set(id, grid)
  }
  const result: { y: number; part: Section }[] = []
  const emitted = new Set<Grid>()
  for (const block of blocks) {
    const grid = tableOf.get(block.id) || selected.find((t) => inside(t, block))
    if (!grid) result.push({ y: block.y, part: { kind: 'text', line: block } })
    else if (!emitted.has(grid)) {
      const rows = Array.from({ length: grid.rows }, () => Array<string>(grid.cols).fill(''))
      for (const cell of grid.cells) rows[cell.row][cell.col] = cell.text
      result.push({ y: grid.y, part: { kind: 'table', rows } })
      emitted.add(grid)
    }
  }
  if (req.format === 'docx') {
    for (const area of images) {
      if (blocks.length && area.w * area.h > pageSize * 0.8) continue
      insertAtHeight(result, { y: area.y, part: picture(page, area, 150) })
    }
  }
  const rows = fields(page)
  if (rows.length) result.push({ y: frame.h, part: { kind: 'table', rows } })
  return result.map((item) => item.part)
}

function plainText(parts: Section[]) {
  const lines: string[] = []
  for (const part of parts) {
    if (part.kind === 'text') lines.push(part.line.text.trim())
    if (part.kind === 'table') for (const row of part.rows) lines.push(row.join('\t'))
  }
  return lines.join('\n') || '[Sin texto reconocido]'
}

function response(body: Blob | string, format: keyof typeof mime) {
  return new Response(body, { headers: { 'Content-Type': mime[format] } })
}

/** Export the current PDF revision, including page order, forms and pending image edits. */
export async function convert(req: Request, pdf: Uint8Array, hooks: Hooks = {}): Promise<Response> {
  const doc = new PDFDocument(pdf)
  try {
    const auth = doc.needsPassword() || hooks.password ? doc.authenticatePassword(hooks.password || '') : 1
    if (!auth) throw Error('La contraseña del PDF es incorrecta.')
    if (!doc.hasPermission('copy') && !(auth & 4))
      throw Error('Se requiere permiso para copiar el contenido.')
    const indices = selection(req.range || '', doc.countPages())
    const { format, dpi = 150 } = req
    const pictures = format === 'png' || format === 'jpg'
    if (pictures && ![96, 150, 300].includes(dpi)) throw Error('Elige una resolución de 96, 150 o 300 ppp.')
    const layout = format === 'docx' && req.wordView === 'layout'
    const archive = pictures && indices.length > 1 ? new Archive() : null
    const word = format === 'docx' ? new WordWriter(layout) : null
    const excel = format === 'xlsx' ? new ExcelWriter() : null
    const pages: string[] = []
    for (const index of indices) {
      const page = doc.loadPage(index)
      try {
        const bounds = pageArea(page)
        if (pictures) {
          const data = render(page, bounds, dpi, format === 'jpg')
          if (!archive) return response(new Blob([data as Uint8Array<ArrayBuffer>]), format)
          archive.add(`Pagina-${String(index + 1).padStart(4, '0')}.${format}`, data)
        } else {
          const parts = layout ? [] : await sections(page, index, req, hooks)
          if (word) word.addPage(parts.length ? parts : [picture(page, bounds, 150)])
          else if (excel) excel.addPage(index + 1, parts, picture(page, bounds, 96))
          else if (format === 'txt') pages.push(`Página ${index + 1}\n\n${plainText(parts)}`)
          else throw Error('Formato de exportación desconocido.')
        }
      } finally {
        page.destroy()
      }
      if (indices.length > 1) await new Promise((resolve) => setTimeout(resolve, 0))
    }
    if (archive) return response(archive.finish(), 'zip')
    if (word) return response(word.finish(), 'docx')
    if (excel) return response(excel.finish(), 'xlsx')
    return response('\ufeff' + pages.join('\n\n'), 'txt')
  } finally {
    doc.destroy()
  }
}
