import { PDFDocument, PDFPage, ColorSpace, Matrix, emptyStore } from 'mupdf'
import { ApiError } from '../model'
import { inspect, paint, fonts } from './engine'
import { applyFields, fields } from './forms'
import { convert, selection } from './convert'
import { recognize, grids } from './recognition'
import { ai } from './ai'
import { compress } from './compress'
import { fastTextDiff } from '../wasm/engine'

declare global {
  interface Window {
    pliegoSave?: (blob: Blob, name: string) => Promise<boolean>
    pliegoHttp?: (url: string, init: RequestInit) => Promise<Response>
  }
}

type Data = Uint8Array<ArrayBuffer>
type Session = {
  bytes: Data
  name: string
  password: string
  copy: boolean
  pages: ReturnType<typeof inspect>[]
  scans: Map<string, any[]>
}
const sessions = new Map<string, Session>()
// A session's source bytes never change. Check signatures once, in bounded chunks.
const checked = new WeakSet<Data>()
function signed(bytes: Data) {
  if (checked.has(bytes)) return false
  const decode = new TextDecoder('latin1'),
    chunk = 256 * 1024
  for (let i = 0; i < bytes.length; i += chunk) {
    if (/\/ByteRange\s*\[\s*0\s+\d+\s+\d+\s+\d+/.test(decode.decode(bytes.subarray(i, i + chunk + 256))))
      return true
  }
  checked.add(bytes)
  return false
}
function json(data: unknown) {
  return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
}
function pdf(data: Data, previous?: number) {
  return new Response(data, {
    headers: { 'Content-Type': 'application/pdf', 'X-Original-Size': String(previous ?? data.length) },
  })
}
function open(bytes: Data, password = '') {
  if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-'))
    throw Error('Selecciona un archivo PDF válido.')
  const doc = new PDFDocument(bytes)
  try {
    const auth = doc.needsPassword() || password ? doc.authenticatePassword(password) : 1
    if (!auth) throw new ApiError('Este PDF requiere una contraseña válida.', 401)
    if (!doc.hasPermission('edit') && !(auth & 4))
      throw new ApiError('Se requiere la contraseña de propietario.', 401)
    if (!doc.getTrailer().get('Root', 'Perms', 'DocMDP').isNull() || signed(bytes))
      throw Error('El PDF tiene una firma digital. Usa una copia sin firmar.')
    return doc
  } catch (error) {
    doc.destroy()
    throw error
  }
}
function write(doc: PDFDocument, options: Record<string, string | number> = {}): Data {
  const buffer = doc.saveToBuffer({ garbage: 3, compress: 'yes', encrypt: 'keep', ...options })
  try {
    return new Uint8Array(buffer.asUint8Array())
  } finally {
    buffer.destroy()
  }
}
function publicBlocks(blocks: any[]) {
  return blocks.map(({ _rects, _masks, _photo, ...rest }) => rest)
}
const yieldFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
async function register(bytes: Data, name: string, password = '', scans = new Map<string, any[]>()) {
  const doc = open(bytes, password)
  try {
    const index: Session['pages'] = [],
      pages = []
    if (!doc.countPages()) throw Error('El PDF no tiene páginas.')
    for (let src = 0; src < doc.countPages(); src++) {
      const page = doc.loadPage(src)
      try {
        const [x, y, r, b] = page.getBounds()
        const info = inspect(page)
        index.push(info)
        pages.push({
          ...info,
          blocks: publicBlocks(info.blocks),
          src,
          w: r - x,
          h: b - y,
          fields: fields(page),
        })
      } finally {
        page.destroy()
      }
      if (src % 6 === 5) await yieldFrame()
    }
    const key = crypto.randomUUID()
    const encrypted = !doc.getTrailer().get('Encrypt').isNull()
    sessions.set(key, {
      name,
      bytes,
      password,
      pages: index,
      scans,
      copy: doc.hasPermission('copy') || !!(password && doc.authenticatePassword(password) & 4),
    })
    return { key, name, bytes: bytes.length, protected: encrypted, fonts, pages }
  } finally {
    doc.destroy()
    emptyStore()
  }
}
function appendBlank(doc: PDFDocument, w = 595.276, h = 841.89) {
  const n = doc.countPages()
  doc.insertPage(n, doc.addPage([0, 0, w, h], 0, {}, ''))
  return n
}
async function load(data: FormData) {
  const kind = data.get('kind')
  if (kind === 'blank') {
    const doc = new PDFDocument()
    try {
      appendBlank(doc)
      return json(await register(write(doc), 'Sin título.pdf'))
    } finally {
      doc.destroy()
    }
  }
  if (kind === 'demo' || kind === 'structure') {
    const demo = kind === 'demo'
    const response = await fetch(demo ? '/demo.pdf' : '/estructura.pdf')
    return json(
      await register(
        new Uint8Array(await response.arrayBuffer()),
        demo ? 'Casa del Valle.pdf' : 'Taller de arquitectura.pdf',
      ),
    )
  }
  const file = data.get('file') as File
  return json(
    await register(
      new Uint8Array(await file.arrayBuffer()),
      file.name || 'Documento.pdf',
      String(data.get('password') || ''),
    ),
  )
}
function scanKey(src: number, lang: string, mode: string) {
  return [src, lang, mode || 'auto'].join('/')
}
function originals(session: Session, spec: any) {
  const items = session.pages[spec.src]?.blocks || []
  if (!spec.ocr) return items
  const lines = session.scans.get(scanKey(spec.src, spec.ocr, spec.ocrMode))
  if (!lines) throw Error('Repite el OCR para recuperar las líneas de esta página.')
  return [...items, ...lines]
}
function apply(page: PDFPage, session: Session, spec: any, draw: boolean) {
  paint(page, spec, originals(session, spec), draw)
  applyFields(page, spec.fields, spec.newFields)
}
function render(session: Session, req: any) {
  const spec = req.page
  const doc = spec.src === null ? new PDFDocument() : open(session.bytes, session.password)
  try {
    const page = doc.loadPage(spec.src ?? appendBlank(doc, spec.w, spec.h))
    try {
      apply(page, session, spec, req.preview)
      const scale = Math.min(
        req.scale,
        Math.sqrt(8000000 / (spec.w * spec.h)),
        7000 / Math.max(spec.w, spec.h),
      )
      const pix = page.toPixmap(Matrix.scale(scale, scale), ColorSpace.DeviceRGB, false, true)
      try {
        return new Response(new Uint8Array(pix.asPNG()), { headers: { 'Content-Type': 'image/png' } })
      } finally {
        pix.destroy()
      }
    } finally {
      page.destroy()
    }
  } finally {
    doc.destroy()
  }
}
function duplicate(doc: PDFDocument, src: number) {
  const page = doc.loadPage(src)
  try {
    if (page.getWidgets().length) throw Error('No se puede duplicar una página con campos.')
  } finally {
    page.destroy()
  }
  const index = doc.countPages()
  doc.graftPage(index, doc, src)
  return index
}
async function exportPdf(session: Session, specs: any[]) {
  const doc = open(session.bytes, session.password)
  try {
    const used = new Set<number>()
    const order = specs.map((spec) => {
      if (spec.src === null) return appendBlank(doc, spec.w, spec.h)
      if (used.has(spec.src)) return duplicate(doc, spec.src)
      used.add(spec.src)
      return spec.src
    })
    if (order.length !== doc.countPages() || order.some((n, i) => n !== i)) doc.rearrangePages(order)
    for (let i = 0; i < specs.length; i++) {
      const page = doc.loadPage(i)
      try {
        apply(page, session, specs[i], true)
      } finally {
        page.destroy()
      }
      if (i % 4 === 3) await yieldFrame()
    }
    return write(doc)
  } finally {
    doc.destroy()
    emptyStore()
  }
}
async function stage(session: Session, sheets: any[]) {
  const doc = open(session.bytes, session.password)
  try {
    const scans = new Map(session.scans)
    const sources = sheets.map((s) => {
      const src = s.src === null ? appendBlank(doc, s.w, s.h) : s.duplicate ? duplicate(doc, s.src) : s.src
      const page = doc.loadPage(src)
      try {
        paint(page, { ...s, hidden: [] }, [], true)
      } finally {
        page.destroy()
      }
      for (const key of scans.keys()) if (key.startsWith(src + '/')) scans.delete(key)
      return src
    })
    return json({ document: await register(write(doc), session.name, session.password, scans), sources })
  } finally {
    doc.destroy()
  }
}
async function compare(a: PDFDocument, b: PDFDocument) {
  function lines(doc: PDFDocument, n: number) {
    if (n >= doc.countPages()) return []
    const page = doc.loadPage(n),
      text = page.toStructuredText('')
    try {
      return text
        .asText()
        .split(/\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    } finally {
      text.destroy()
      page.destroy()
    }
  }
  const pages = []
  const summary = { added: 0, removed: 0, equal: 0 }
  let total = 0
  for (let n = 0; n < Math.max(a.countPages(), b.countPages()); n++) {
    const x = lines(a, n),
      y = lines(b, n)
    const diff = await fastTextDiff(x.join('\n'), y.join('\n'))
    const { added, removed } = diff
    summary.added += diff.summary.added
    summary.removed += diff.summary.removed
    summary.equal += diff.summary.equal
    if (added.length || removed.length) {
      total++
      if (pages.length < 200) pages.push({ number: n + 1, added, removed })
    }
  }
  return json({ total, pages, truncated: total > pages.length, summary })
}
async function tools(session: Session, form: FormData) {
  const action = form.get('action')
  const specs = JSON.parse(await (form.get('pages') as Blob).text())
  const opts = JSON.parse(String(form.get('options')))
  const source = await exportPdf(session, specs)
  const doc = open(source, session.password)
  let password = session.password,
    focus = Number(form.get('current'))
  const saving: Record<string, string | number> = {}
  try {
    const chosen = selection(opts.range, doc.countPages())
    if (action === 'compare' || action === 'merge') {
      const other = open(new Uint8Array(await (form.get('extra') as File).arrayBuffer()))
      try {
        if (action === 'compare') return compare(doc, other)
        if (other.countPages() && !other.getTrailer().get('Root', 'AcroForm').isNull())
          other.bake(false, true)
        const map = doc.newGraftMap()
        try {
          for (let n = 0; n < other.countPages(); n++) map.graftPage(-1, other, n)
        } finally {
          map.destroy()
        }
      } finally {
        other.destroy()
      }
    } else if (action === 'extract') {
      doc.rearrangePages(chosen)
    } else if (action === 'protect') {
      password = opts.password
      if (!password || /[,\x00-\x1f]/.test(password) || new TextEncoder().encode(password).length > 127)
        throw Error('Usa entre 1 y 127 bytes y evita las comas en la contraseña.')
      Object.assign(saving, { encrypt: 'aes-256', 'user-password': password, 'owner-password': password })
    } else if (action === 'compress') {
      await compress(doc)
      Object.assign(saving, { garbage: 4, 'compress-images': 'yes', 'compress-fonts': 'yes', objstms: 'yes' })
    } else {
      if (!chosen.includes(focus)) focus = chosen[0]
      for (const [ordinal, src] of chosen.entries()) {
        const page = doc.loadPage(src)
        try {
          if (action === 'rotate') {
            const obj = page.getObject()
            obj.put('Rotate', ((obj.getInheritable('Rotate').asNumber() || 0) + opts.degrees + 360) % 360)
            continue
          }
          const [x, y, r, b] = page.getBounds(),
            w = r - x,
            h = b - y
          const mark = action === 'watermark'
          const text = mark ? opts.text : String(opts.start + ordinal)
          const size = mark ? Math.min(w * 0.15, (w * 1.2) / Math.max(1, text.length)) : 11
          const item = {
            kind: 'text' as const,
            font: 'Arial',
            text,
            size,
            lineHeight: 1.16,
            letterSpacing: 0,
            color: mark ? '#455675' : '#243755',
            opacity: mark ? opts.opacity : 1,
            angle: mark ? -32 : 0,
            x: mark ? w * 0.13 : 25,
            y: mark ? h * 0.5 + w * 0.21 - size / 2 : h - 33,
            w: mark ? w * 0.88 : w - 50,
            h: size * 1.2,
            align: mark ? 'center' : opts.position,
            bold: mark,
          }
          paint(page, { hidden: [], items: [item], imageEdits: [] }, [], true)
        } finally {
          page.destroy()
        }
      }
    }
    const data = write(doc, saving)
    const unchanged = action === 'compress' && data.length >= source.length
    if (form.get('apply') !== '1') return pdf(unchanged ? source : data, source.length)
    if (unchanged) return json({ unchanged: true })
    return json({ document: await register(data, session.name, password), previous: source.length, focus })
  } finally {
    doc.destroy()
  }
}

export async function request(path: string, req: any, signal?: AbortSignal): Promise<Response> {
  if (path === 'open') return load(req)
  if (path === 'close' || path === 'ping') {
    if (path === 'close') for (const key of req.keys || [req.key]) sessions.delete(key)
    return new Response(null, { status: 204 })
  }
  const session = sessions.get(req instanceof FormData ? String(req.get('key')) : req.key)
  if (!session) throw Error('Vuelve a abrir el documento para continuar.')
  if (path === 'original') return pdf(session.bytes)
  if (path === 'render') return render(session, req)
  if (path === 'export') return pdf(await exportPdf(session, req.pages))
  if (path === 'ocr-images') return stage(session, req.pages)
  if (path === 'tools') return tools(session, req)
  if (path.startsWith('ai/')) return ai(path, req, signal)
  if (path === 'convert') {
    if (!session.copy) throw Error('El PDF requiere permiso para copiar contenido.')
    return convert(req, await exportPdf(session, req.pages), {
      password: session.password,
      ocr: (page) => recognize(page),
      grids,
    })
  }
  const doc = open(session.bytes, session.password)
  try {
    const page = doc.loadPage(req.src)
    try {
      if (path === 'tables') return json({ tables: grids(page, originals(session, req)) })
      if (path === 'ocr') {
        const key = scanKey(req.src, req.lang, req.mode)
        if (!session.scans.has(key)) {
          const lines = await recognize(page, req.lang, req.mode, session.pages[req.src])
          session.scans.set(key, lines)
        }
        return json({ blocks: publicBlocks(session.scans.get(key)!) })
      }
      throw Error('Operación desconocida.')
    } finally {
      page.destroy()
    }
  } finally {
    doc.destroy()
  }
}
