import * as pdf from 'mupdf'
import type { Block } from '../model'
import { inspect, fonts, type Source } from './engineText'
export { inspect, fonts }

type Resources = Record<string, Record<string, pdf.PDFObject>>
type Edit = Partial<Block> & { opacity?: number }
type ImageEdit = { id: string; box: number[] | null }
type Spec = { hidden?: string[]; items?: Edit[]; imageEdits?: ImageEdit[]; ocr?: string }

function number(n: number) {
  if (!Number.isFinite(n) || Math.abs(n) > 1e8) throw Error('Medida fuera de rango.')
  return n.toFixed(7).replace(/\.?0+$/, '')
}
const values = (array: number[]) => array.map(number).join(' ')
function color(hex?: string) {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return '0 0 0'
  return values([1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255))
}

function cloneDictionary(doc: pdf.PDFDocument, original: pdf.PDFObject) {
  const copy = doc.newDictionary()
  if (original.isDictionary()) original.forEach((item, key) => copy.put(key, item))
  return copy
}

// Page resources can be inherited or shared. Never write through to the
// dictionaries of another page. Keep previous compressed streams as-is.
export function appendContent(page: pdf.PDFPage, content: string, additions: Resources = {}) {
  if (!content.trim()) return
  const doc = page._doc,
    object = page.getObject()
  const resources = cloneDictionary(doc, object.getInheritable('Resources'))
  for (const [group, entries] of Object.entries(additions)) {
    const section = cloneDictionary(doc, resources.get(group))
    for (const [key, value] of Object.entries(entries)) section.put(key, value)
    resources.put(group, section)
  }
  object.put('Resources', resources)
  const old = object.get('Contents'),
    streams = doc.newArray()
  streams.push(doc.addStream('q\n', {}))
  if (old.isArray()) old.forEach((stream) => streams.push(stream))
  else if (old.isStream()) streams.push(old)
  streams.push(doc.addStream('\nQ\nq\n' + content + '\nQ\n', {}))
  object.put('Contents', streams)
}

function remove(page: pdf.PDFPage, rects: pdf.Rect[], kind: 'text' | 'image') {
  if (!rects.length) return
  if (page.getAnnotations().some((annot) => annot.getType() === 'Redact'))
    throw Error('Hay marcas de censura pendientes. Resuélvelas antes de editar la página.')
  const object = page.getObject()
  const old = object.get('Annots'),
    keep = page._doc.newArray()
  if (old.isArray()) old.forEach((item) => keep.push(item))
  for (const rect of rects) {
    const annot = page.createAnnotation('Redact')
    annot.setRect(rect)
  }
  page.applyRedactions(
    false,
    kind === 'image' ? pdf.PDFPage.REDACT_IMAGE_REMOVE : pdf.PDFPage.REDACT_IMAGE_NONE,
    pdf.PDFPage.REDACT_LINE_ART_NONE,
    kind === 'text' ? pdf.PDFPage.REDACT_TEXT_REMOVE : pdf.PDFPage.REDACT_TEXT_NONE,
  )
  // Redaction normally deletes overlapping links. Restore the original list,
  // including AcroForm widgets, and drop the temporary redaction handles.
  if (keep.length) object.put('Annots', keep)
  page._annots = null
}

function fontName(item: Edit) {
  if (item.font === 'Times New Roman')
    return 'Times-' + (item.bold ? (item.italic ? 'BoldItalic' : 'Bold') : item.italic ? 'Italic' : 'Roman')
  return (
    (item.font === 'Courier New' ? 'Courier' : 'Helvetica') +
    (item.bold ? (item.italic ? '-BoldOblique' : '-Bold') : item.italic ? '-Oblique' : '')
  )
}

function createLayer(page: pdf.PDFPage) {
  const resources: Resources = {},
    commands: string[] = []
  const typefaces = new Map<string, { key: string; font: pdf.Font }>()
  const doc = page._doc
  const old = page.getObject().getInheritable('Resources')
  let serial = doc.countObjects()
  function register(group: string, value: pdf.PDFObject) {
    let key = 'Pliego' + serial++
    while (!old.get(group, key).isNull()) key = 'Pliego' + serial++
    resources[group] ??= {}
    resources[group][key] = value
    return key
  }
  function typeface(name: string) {
    let face = typefaces.get(name)
    if (!face) {
      const font = new pdf.Font(name)
      face = { font, key: register('Font', doc.addFont(font)) }
      typefaces.set(name, face)
    }
    return face
  }
  function alpha(opacity: number) {
    if (opacity >= 1) return ''
    const value = Math.max(0, opacity)
    const state = doc.addObject({ Type: 'ExtGState', ca: value, CA: value })
    return '/' + register('ExtGState', state) + ' gs'
  }
  function paintText(item: Edit, invisible = false) {
    if (!item.text?.trim()) return
    const face = typeface(fontName(item))
    const size = item.size ?? 12,
      spacing = item.letterSpacing ?? 0,
      width = item.w ?? 0
    const step = size * (item.lineHeight ?? 1.2)
    const rotation = pdf.Matrix.rotate(item.angle || 0)
    rotation[4] = item.x ?? 0
    rotation[5] = item.y ?? 0
    commands.push('q', values(rotation) + ' cm', color(item.color) + ' rg', alpha(item.opacity ?? 1))
    const lines = item.lines ?? item.text.split('\n')
    let cursor = 0
    for (let n = 0; n < lines.length; n++) {
      const line = lines[n].replace(/\t/g, '    ').normalize('NFC')
      if (!line) continue
      const glyphs = [...line].map((char) => {
        let selected = face
        const code = char.codePointAt(0)!
        let gid = face.font.encodeCharacter(code)
        if (!gid && code >= 0x2e80 && code <= 0xffef) {
          selected = typeface('zh-Hans')
          gid = selected.font.encodeCharacter(code)
        }
        if (!gid) {
          if (!invisible) throw Error('La fuente seleccionada no incluye el carácter «' + char + '».')
          gid = selected.font.encodeCharacter('?')
        }
        return {
          key: selected.key,
          hex: gid.toString(16).padStart(4, '0'),
          space: char === ' ',
          width: selected.font.advanceGlyph(gid) * size + spacing,
        }
      })
      const length = glyphs.reduce((sum, g) => sum + g.width, 0)
      const offset = item.align === 'center' ? 0.5 : item.align === 'right' ? 1 : 0
      const start = (width - length) * offset,
        base = (n + 0.5) * step + size * 0.35
      const spaces = glyphs.filter((g) => g.space).length
      const found = item.text.indexOf(lines[n], cursor)
      if (found !== -1) cursor = found + lines[n].length
      const justify =
        item.align === 'justify' && spaces && n + 1 < lines.length && !/^ *\n/.test(item.text.slice(cursor))
      const extra = justify ? Math.max(0, width - length) / spaces : 0
      commands.push(
        'BT',
        invisible ? '3 Tr' : '0 Tr',
        number(spacing) + ' Tc',
        '0 Tw',
        '1 0 0 -1 ' + values([start, base]) + ' Tm',
      )
      let key = '',
        text = ''
      for (const glyph of glyphs) {
        if (key !== glyph.key) {
          if (text) commands.push('[' + text + '>] TJ')
          commands.push('/' + glyph.key + ' ' + number(size) + ' Tf')
          key = glyph.key
          text = '<'
        }
        text += glyph.hex
        if (glyph.space && extra) text += '> ' + number((-extra * 1000) / size) + ' <'
      }
      commands.push('[' + text + '>] TJ', 'ET')
      const rule = (delta: number) =>
        commands.push(values([start, base + delta * size, length + extra * spaces, size * 0.055]) + ' re f')
      if (!invisible && item.underline) rule(0.1)
      if (!invisible && item.strike) rule(-0.29)
    }
    commands.push('Q')
  }
  function placeImage(image: pdf.Image, matrix: pdf.Matrix, clip?: pdf.Rect) {
    const key = register('XObject', doc.addImage(image))
    commands.push('q')
    if (clip) commands.push(values(clip) + ' re W n')
    commands.push(values(matrix) + ' cm', '/' + key + ' Do', 'Q')
  }
  function item(edit: Edit) {
    const { x = 0, y = 0, w = 1, h = 1 } = edit
    if (edit.kind === 'mark') {
      commands.push(
        'q',
        alpha(edit.opacity ?? 0.38),
        color(edit.color) + ' rg',
        values([x, y, w, h]) + ' re f',
        'Q',
      )
    } else if (edit.kind === 'image') {
      if (!edit.data || !/^data:image\/(png|jpeg);base64,/.test(edit.data))
        throw Error('Usa una imagen PNG o JPG.')
      const data = atob(edit.data.slice(edit.data.indexOf(',') + 1))
      const image = new pdf.Image(Uint8Array.from(data, (c) => c.charCodeAt(0)))
      try {
        if (image.getWidth() * image.getHeight() > 36000000)
          throw Error('La imagen supera los 36 megapíxeles.')
        placeImage(image, [w, 0, 0, -h, x, y + h])
      } finally {
        image.destroy()
      }
    } else paintText(edit)
  }
  return {
    item,
    placeImage,
    paintText,
    commit() {
      if (!commands.length) return
      // Convert all display-space operations through the inverse page matrix
      // once. This includes rotation, CropBox offsets and UserUnit scaling.
      appendContent(
        page,
        values(pdf.Matrix.invert(page.getTransform())) + ' cm\n' + commands.join('\n'),
        resources,
      )
    },
    destroy() {
      for (const face of typefaces.values()) face.font.destroy()
    },
  }
}
type Layer = ReturnType<typeof createLayer>

function transformImages(page: pdf.PDFPage, edits: ImageEdit[], layer: Layer) {
  if (!edits.length) return
  const changes = new Map(edits.map((e) => [e.id, e.box]))
  const hits: pdf.Rect[] = []
  let count = 0
  const display = page.toDisplayList(false)
  try {
    const structured = display.toStructuredText('preserve-images')
    try {
      structured.walk({
        onImageBlock([left, top, right, bottom], transform, image) {
          try {
            if (right <= left || bottom <= top) return
            const id = 'im' + count++
            if (!changes.has(id)) return
            const width = right - left,
              height = bottom - top
            const cx = (left + right) / 2,
              cy = (top + bottom) / 2,
              d = Math.min(0.1, width * 0.1, height * 0.1)
            hits.push([cx - d, cy - d, cx + d, cy + d])
            const dest = changes.get(id)
            if (!dest) return
            const [x, y, w, h] = dest
            if (w <= 0 || h <= 0) throw Error('Tamaño de imagen inválido.')
            const delta: pdf.Matrix = [
              w / width,
              0,
              0,
              h / height,
              x - (left * w) / width,
              y - (top * h) / height,
            ]
            const matrix = pdf.Matrix.concat(pdf.Matrix.concat([1, 0, 0, -1, 0, 1], transform), delta)
            layer.placeImage(image, matrix, [x, y, w, h])
          } finally {
            image.destroy()
          }
        },
      })
    } finally {
      structured.destroy()
    }
  } finally {
    display.destroy()
  }
  if (hits.length !== edits.length) throw Error('No se pudo identificar la imagen original.')
  remove(page, hits, 'image')
  if (inspect(page).images.length !== count - hits.length)
    throw Error('Las imágenes se superponen y no se pudieron separar con precisión.')
}

// Interpolate surrounding pixels for each changed word on photographic scans.
// This is a visual repair, not a secure redaction of the underlying image.
function eraseScans(page: pdf.PDFPage, blocks: Source[], layer: Layer) {
  if (!blocks.length) return
  const [, , w, h] = page.getBounds()
  const scale = Math.min(2, Math.sqrt(3000000 / (w * h)), 3000 / Math.max(w, h))
  const photo = blocks.some((b) => b._photo)
    ? page.toPixmap(pdf.Matrix.scale(scale, scale), pdf.ColorSpace.DeviceRGB, false, false)
    : undefined
  try {
    const src = photo?.getPixels(),
      width = photo?.getWidth() || 0,
      height = photo?.getHeight() || 0
    const canvas = document.createElement('canvas')
    for (const block of blocks) {
      const regions = block._masks?.length
        ? block._masks
        : [[block.x, block.y, block.x + block.w, block.y + block.h]]
      for (const [x, y, right, bottom] of regions) {
        const area = { x, y, w: right - x, h: bottom - y }
        if (!src || !block._photo) {
          layer.item({ ...area, kind: 'mark', color: block.backgroundColor || '#ffffff', opacity: 1 })
          continue
        }
        canvas.width = Math.max(1, Math.ceil(area.w * scale))
        canvas.height = Math.max(1, Math.ceil(area.h * scale))
        const ctx = canvas.getContext('2d')!,
          patch = ctx.createImageData(canvas.width, canvas.height)
        const top = Math.max(0, Math.floor(y * scale) - 1),
          base = Math.min(height - 1, Math.ceil(bottom * scale) + 1)
        for (let i = 0; i < canvas.width; i++) {
          const u = Math.max(0, Math.min(width - 1, Math.floor(x * scale) + i))
          const a = (top * width + u) * 3,
            b = (base * width + u) * 3
          for (let j = 0; j < canvas.height; j++) {
            const at = 4 * (j * canvas.width + i),
              t = (j + 1) / (canvas.height + 1)
            for (let k = 0; k < 3; k++) patch.data[at + k] = src[a + k] * (1 - t) + src[b + k] * t
            patch.data[at + 3] = 255
          }
        }
        ctx.putImageData(patch, 0, 0)
        layer.item({ ...area, kind: 'image', data: canvas.toDataURL('image/png') })
      }
    }
    canvas.width = canvas.height = 1
  } finally {
    photo?.destroy()
  }
}

export function addSearchText(page: pdf.PDFPage, blocks: Source[]) {
  const layer = createLayer(page)
  try {
    for (const block of blocks) layer.paintText(block, true)
    layer.commit()
  } finally {
    layer.destroy()
  }
}

export function paint(page: pdf.PDFPage, spec: Spec, originals: Source[], draw: boolean) {
  const hidden = new Set(spec.hidden ?? [])
  const removed = originals.filter((b) => hidden.has(b.id))
  if (removed.length !== hidden.size)
    throw Error('No se pudo identificar el texto original. Vuelve a abrir el documento.')
  const layer = createLayer(page)
  try {
    transformImages(page, spec.imageEdits ?? [], layer)
    const digital = removed.filter((b) => !b.ocr)
    if (digital.length) {
      const source = digital.some((b) => !b._rects)
        ? inspect(page).blocks.filter((b) => hidden.has(b.id))
        : digital
      if (source.length !== digital.length) throw Error('Falta el texto de origen.')
      remove(
        page,
        source.flatMap((b) => b._rects ?? []),
        'text',
      )
    }
    eraseScans(
      page,
      removed.filter((b) => b.ocr),
      layer,
    )
    if (draw) {
      for (const item of spec.items ?? []) layer.item(item)
      if (spec.ocr) for (const b of originals) if (b.ocr && !hidden.has(b.id)) layer.paintText(b, true)
    }
    layer.commit()
  } finally {
    layer.destroy()
  }
}
