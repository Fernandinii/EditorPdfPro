import { ColorSpace, Device, DrawDevice, Matrix, PDFDocument, PDFObject, PDFPage, Pixmap } from 'mupdf'
import { compressImageRgba } from '../wasm/engine'

const WASM_MAX_PIXELS = 8_000_000

function copy(doc: PDFDocument, source: PDFObject) {
  const result = doc.newDictionary()
  source.forEach((value, key) => result.put(key, value))
  return result
}

// Calculate resolution from the placement matrix, before cropping. A logo
// used twice at different sizes must still look sharp in its largest frame.
function scaleByImage(page: PDFPage) {
  const ratios = new Map<number, number>()
  const device = new Device({
    fillImage(image, [a, b, c, d]) {
      try {
        const ratio = Math.max(Math.hypot(a, b) / image.getWidth(), Math.hypot(c, d) / image.getHeight())
        ratios.set(image.pointer, Math.max(ratios.get(image.pointer) || 0, ratio))
      } finally {
        image.destroy()
      }
    },
  })
  try {
    page.runPageContents(device, Matrix.identity)
    device.close()
  } finally {
    device.destroy()
  }
  return ratios
}

function rgbToRgba(pix: Pixmap): Uint8Array | null {
  if (pix.getAlpha() || pix.getNumberOfComponents() !== 3) return null
  const width = pix.getWidth(),
    height = pix.getHeight(),
    stride = pix.getStride(),
    source = pix.getPixels(),
    rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    let from = y * stride
    let to = y * width * 4
    for (let x = 0; x < width; x++, from += 3, to += 4) {
      rgba[to] = source[from]
      rgba[to + 1] = source[from + 1]
      rgba[to + 2] = source[from + 2]
      rgba[to + 3] = 255
    }
  }
  return rgba
}

async function downsample(
  doc: PDFDocument,
  source: PDFObject,
  ratios: Map<number, number>,
  cache: Map<string, PDFObject | null>,
) {
  if (
    !source.isStream() ||
    source.get('Subtype').asName() !== 'Image' ||
    source.get('BitsPerComponent').asNumber() !== 8
  )
    return
  if (
    ['SMask', 'Mask', 'ImageMask', 'Decode', 'SMaskInData', 'OC', 'Alternates', 'StructParent'].some(
      (k) => !source.get(k).isNull(),
    )
  )
    return
  const space = source.get('ColorSpace').asName()
  const oldLength = source.get('Length').asNumber()
  if (!['DeviceRGB', 'DeviceGray'].includes(space) || oldLength < 50000) return
  const image = doc.loadImage(source)
  try {
    const pixels = image.getWidth() * image.getHeight()
    const ratio = ratios.get(image.pointer)
    if (!ratio || pixels > 36000000 || pixels < 240000 || image.getMask()) return
    const shrink = ratio < 72 / 240
    if (!shrink && (!source.get('Filter').toString().includes('DCTDecode') || oldLength < 400000)) return
    const scale = shrink
      ? Math.max((180 / 72) * ratio, 128 / Math.min(image.getWidth(), image.getHeight()))
      : 1
    if (scale > 1 || pixels * scale * scale > 8000000) return
    const w = Math.ceil(image.getWidth() * scale),
      h = Math.ceil(image.getHeight() * scale)
    const key = [source.asIndirect(), w, h].join('/')
    if (cache.has(key)) return cache.get(key)

    let jpeg: Uint8Array | null = null
    let outW = w,
      outH = h
    if (space === 'DeviceRGB' && pixels <= WASM_MAX_PIXELS) {
      let sourcePix: Pixmap | undefined
      try {
        sourcePix = image.toPixmap()
        const rgba = rgbToRgba(sourcePix)
        const iw = sourcePix.getWidth(),
          ih = sourcePix.getHeight()
        if (rgba && iw === image.getWidth() && ih === image.getHeight()) {
          const maxDim = shrink ? Math.max(w, h) : 0
          const encoded = await compressImageRgba(rgba, iw, ih, 85, maxDim)
          if (encoded?.length) {
            jpeg = encoded
            if (maxDim > 0) {
              const outScale = maxDim / Math.max(iw, ih)
              outW = Math.max(1, Math.round(iw * outScale))
              outH = Math.max(1, Math.round(ih * outScale))
            } else {
              outW = iw
              outH = ih
            }
          }
        }
      } catch {
        jpeg = null
      } finally {
        sourcePix?.destroy()
      }
    }

    if (!jpeg) {
      const pix = new Pixmap(
        space === 'DeviceGray' ? ColorSpace.DeviceGray : ColorSpace.DeviceRGB,
        [0, 0, w, h],
        false,
      )
      try {
        const device = new DrawDevice(Matrix.identity, pix)
        try {
          device.fillImage(image, [w, 0, 0, h, 0, 0], 1)
          device.close()
        } finally {
          device.destroy()
        }
        jpeg = new Uint8Array(pix.asJPEG(85))
        outW = w
        outH = h
      } finally {
        pix.destroy()
      }
    }

    const replacement =
      jpeg.length < oldLength * 0.85
        ? doc.addRawStream(jpeg, {
            Type: 'XObject',
            Subtype: 'Image',
            Filter: 'DCTDecode',
            Width: outW,
            Height: outH,
            ColorSpace: space,
            BitsPerComponent: 8,
            Interpolate: source.get('Interpolate').asBoolean(),
          })
        : null
    cache.set(key, replacement)
    return replacement
  } finally {
    image.destroy()
  }
}

export async function compress(doc: PDFDocument): Promise<void> {
  if (!doc.getTrailer().get('Encrypt').isNull()) return
  const cache = new Map<string, PDFObject | null>()
  for (let n = 0; n < doc.countPages(); n++) {
    const page = doc.loadPage(n)
    try {
      const object = page.getObject(),
        resources = object.getInheritable('Resources')
      const xobjects = resources.get('XObject')
      if (!xobjects.isDictionary()) continue
      const ratios = scaleByImage(page)
      if (!ratios.size) continue
      // Give this page its own resource dictionary. Masks, form appearance
      // streams and other pages can continue to reference the original data.
      const changes = new Map<string, PDFObject>()
      const entries: [string, PDFObject][] = []
      xobjects.forEach((reference, name) => entries.push([String(name), reference]))
      for (const [name, reference] of entries) {
        try {
          const image = await downsample(doc, reference, ratios, cache)
          if (image) changes.set(name, image)
        } catch {
          // An unsupported image codec should not prevent lossless PDF compression.
        }
      }
      if (!changes.size) continue
      const local = copy(doc, resources),
        images = copy(doc, xobjects)
      for (const [name, ref] of changes) images.put(name, ref)
      local.put('XObject', images)
      object.put('Resources', local)
    } finally {
      page.destroy()
    }
  }
}
