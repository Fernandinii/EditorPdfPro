import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate'

export type TextLine = {
  text: string
  bold?: boolean
  italic?: boolean
  color?: string
  size?: number
}
export type Section =
  | { kind: 'text'; line: TextLine }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'image'; width: number; height: number; png: Uint8Array }

/** Feed pages to the ZIP in order and release rendered images as soon as possible. */
export class Archive {
  private chunks: BlobPart[] = []
  private stream = new Zip((error, chunk) => {
    if (error) throw error
    this.chunks.push(chunk)
  })

  add(name: string, content: string | Uint8Array) {
    const entry = typeof content === 'string' ? new ZipDeflate(name, { level: 4 }) : new ZipPassThrough(name)
    this.stream.add(entry)
    entry.push(typeof content === 'string' ? strToU8(content) : content, true)
  }

  finish() {
    this.stream.end()
    return new Blob(this.chunks)
  }
}

const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const pkg = 'http://schemas.openxmlformats.org/package/2006'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006'
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const openXml = 'application/vnd.openxmlformats-officedocument'
const emu = (pt: number) => Math.round(pt * 12700)

// Only PDF text enters XML. Filenames and identifiers are generated counters.
function escapeText(value: string) {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function relationships(entries: [string, string][]) {
  const rels = entries.map(
    ([kind, target], n) => `<Relationship Id="rId${n + 1}" Type="${office}/${kind}" Target="${target}"/>`,
  )
  return declaration + `<Relationships xmlns="${pkg}/relationships">${rels.join('')}</Relationships>`
}

class OfficeArchive extends Archive {
  private types: string[] = []

  xml(name: string, type: string, content: string) {
    this.types.push(`<Override PartName="/${name}" ContentType="${openXml}.${type}+xml"/>`)
    this.add(name, declaration + content)
  }

  complete(main: string) {
    this.add('_rels/.rels', relationships([['officeDocument', main]]))
    this.add(
      '[Content_Types].xml',
      declaration +
        `<Types xmlns="${pkg}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Default Extension="png" ContentType="image/png"/>
      ${this.types.join('')}</Types>`,
    )
    return this.finish()
  }
}

function wordText(value: string) {
  return escapeText(value)
    .split(/\r?\n/)
    .map((line) => `<w:t xml:space="preserve">${line}</w:t>`)
    .join('<w:br/>')
}

function wordTable(rows: string[][]) {
  const width = Math.floor(9360 / rows[0].length)
  const columns = rows[0].map(() => `<w:gridCol w:w="${width}"/>`).join('')
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((edge) => `<w:${edge} w:val="single" w:sz="4" w:color="CCD8E6"/>`)
    .join('')
  const lines = rows.map((row, i) => {
    const cells = row.map(
      (value) => `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${width}"/>
      ${i ? '' : '<w:shd w:val="clear" w:fill="E4EFF9"/>'}</w:tcPr>
      <w:p><w:r><w:rPr>${i ? '' : '<w:b/>'}<w:sz w:val="18"/></w:rPr>${wordText(value)}</w:r></w:p></w:tc>`,
    )
    return `<w:tr>${cells.join('')}</w:tr>`
  })
  return `<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="9360"/><w:tblBorders>${borders}</w:tblBorders>
    </w:tblPr><w:tblGrid>${columns}</w:tblGrid>${lines.join('')}</w:tbl><w:p/>`
}

function imageShape(cx: number, cy: number) {
  return `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`
}

export class WordWriter {
  private archive = new OfficeArchive()
  private content: string[] = []
  private images: [string, string][] = []

  constructor(private layout: boolean) {}

  addPage(parts: Section[]) {
    let newPage = this.content.length > 0
    if (newPage && !this.layout) this.content.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
    for (const part of parts) {
      if (part.kind === 'text') {
        const { size, color, bold, italic, text } = part.line
        const halfPoints = Math.round(2 * Math.max(8, Math.min(size || 11, 36)))
        const ink =
          color && /^#[\da-f]{6}$/i.test(color) && color.toLowerCase() !== '#ffffff'
            ? `<w:color w:val="${color.slice(1)}"/>`
            : ''
        this.content.push(`<w:p><w:pPr><w:spacing w:after="80"/></w:pPr><w:r><w:rPr>
          ${bold ? '<w:b/>' : ''}${italic ? '<w:i/>' : ''}${ink}<w:sz w:val="${halfPoints}"/>
          </w:rPr>${wordText(text.trim())}</w:r></w:p>`)
      } else if (part.kind === 'table') {
        this.content.push(wordTable(part.rows))
      } else {
        const id = this.images.length + 1
        const name = `media/image${id}.png`
        this.archive.add('word/' + name, part.png)
        this.images.push(['image', name])
        const scale = this.layout
          ? Math.min(576 / part.width, 738 / part.height)
          : Math.min(1, 468 / part.width, 630 / part.height)
        const cx = emu(part.width * scale),
          cy = emu(part.height * scale)
        const before = this.layout && newPage ? '<w:pageBreakBefore/>' : ''
        this.content
          .push(`<w:p><w:pPr>${before}<w:spacing w:before="0" w:after="0"/><w:jc w:val="center"/></w:pPr>
          <w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Imagen ${id}"/>
          <a:graphic><a:graphicData uri="${drawing}/picture"><pic:pic>
          <pic:nvPicPr><pic:cNvPr id="${id}" name="Imagen ${id}"/><pic:cNvPicPr/></pic:nvPicPr>
          <pic:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
          <pic:spPr>${imageShape(cx, cy)}</pic:spPr></pic:pic></a:graphicData></a:graphic>
          </wp:inline></w:drawing></w:r></w:p>`)
      }
      newPage = false
    }
  }

  finish() {
    const margin = this.layout ? 320 : 1080
    this.archive.xml(
      'word/document.xml',
      'wordprocessingml.document.main',
      `<w:document xmlns:w="${word}" xmlns:r="${office}" xmlns:a="${drawing}/main"
       xmlns:wp="${drawing}/wordprocessingDrawing" xmlns:pic="${drawing}/picture">
       <w:body>${this.content.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>
       <w:pgMar w:top="${margin}" w:bottom="${margin}" w:left="${margin}" w:right="${margin}"
       w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    )
    if (this.images.length) this.archive.add('word/_rels/document.xml.rels', relationships(this.images))
    return this.archive.complete('word/document.xml')
  }
}

function columnName(column: number) {
  let name = ''
  while (column > 0) {
    column--
    name = String.fromCharCode(65 + (column % 26)) + name
    column = Math.floor(column / 26)
  }
  return name
}

const styles = `<styleSheet xmlns="${spreadsheet}">
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF21436D"/><bgColor indexed="64"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">
      <alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1" applyAlignment="1">
      <alignment vertical="center" wrapText="1"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

export class ExcelWriter {
  private archive = new OfficeArchive()
  private sheets: string[] = []
  private links: [string, string][] = []

  addPage(pageNumber: number, parts: Section[], preview: Extract<Section, { kind: 'image' }>) {
    const id = this.sheets.length + 1
    const sheetFile = `worksheets/sheet${id}.xml`
    this.links.push(['worksheet', sheetFile])
    this.sheets.push(`<sheet name="Página ${pageNumber}" sheetId="${id}" r:id="rId${id}"/>`)
    const width = parts.reduce((n, part) => (part.kind === 'table' ? Math.max(n, part.rows[0].length) : n), 1)
    const rows: string[] = [],
      merges: string[] = []
    let line = 1
    for (const part of parts) {
      if (part.kind === 'image') continue
      const group = part.kind === 'table' ? part.rows : [[part.line.text.trim()]]
      group.forEach((values, index) => {
        if (values.length === 1 && width > 1)
          merges.push(`<mergeCell ref="A${line}:${columnName(width)}${line}"/>`)
        const span = width === 1 ? 90 : values.length > 1 ? 29 : 29 * width
        let height = 1
        const cells = values.map((value, col) => {
          const count = value.split('\n').reduce((sum, s) => sum + Math.max(1, Math.ceil(s.length / span)), 0)
          height = Math.max(height, count)
          // Inline strings keep identifiers and leading equals signs as literal PDF text.
          const literal = escapeText(value).replace(/_x([0-9a-fA-F]{4})_/g, '_x005F_x$1_')
          return `<c r="${columnName(col + 1)}${line}" t="inlineStr" s="${!index && group.length > 1 ? 1 : 0}">
            <is><t xml:space="preserve">${literal}</t></is></c>`
        })
        rows.push(
          `<row r="${line}" ht="${Math.min(400, 17 * height + 9)}" customHeight="1">${cells.join('')}</row>`,
        )
        line++
      })
      if (part.kind === 'table') line++
    }
    const merged = merges.length ? `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>` : ''
    this.archive.xml(
      'xl/' + sheetFile,
      'spreadsheetml.worksheet',
      `<worksheet xmlns="${spreadsheet}" xmlns:r="${office}">
      <sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>
      <cols><col min="1" max="${width}" width="${width === 1 ? 95 : 32}" customWidth="1"/></cols>
      <sheetData>${rows.join('')}</sheetData>${merged}<drawing r:id="rId1"/></worksheet>`,
    )

    const scale = Math.min(1, 495 / preview.width, 675 / preview.height)
    const cx = emu(preview.width * scale),
      cy = emu(preview.height * scale)
    this.archive.add(
      `xl/worksheets/_rels/sheet${id}.xml.rels`,
      relationships([['drawing', `../drawings/drawing${id}.xml`]]),
    )
    this.archive.xml(
      `xl/drawings/drawing${id}.xml`,
      'drawing',
      `<xdr:wsDr xmlns:xdr="${drawing}/spreadsheetDrawing" xmlns:a="${drawing}/main" xmlns:r="${office}">
      <xdr:oneCellAnchor><xdr:from><xdr:col>${width + 1}</xdr:col><xdr:colOff>0</xdr:colOff>
      <xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${cx}" cy="${cy}"/>
      <xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="Página ${pageNumber}"/><xdr:cNvPicPr/></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
      <xdr:spPr>${imageShape(cx, cy)}</xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`,
    )
    this.archive.add(
      `xl/drawings/_rels/drawing${id}.xml.rels`,
      relationships([['image', `../media/page${id}.png`]]),
    )
    this.archive.add(`xl/media/page${id}.png`, preview.png)
  }

  finish() {
    this.links.push(['styles', 'styles.xml'])
    this.archive.xml('xl/styles.xml', 'spreadsheetml.styles', styles)
    this.archive.xml(
      'xl/workbook.xml',
      'spreadsheetml.sheet.main',
      `<workbook xmlns="${spreadsheet}" xmlns:r="${office}"><sheets>${this.sheets.join('')}</sheets></workbook>`,
    )
    this.archive.add('xl/_rels/workbook.xml.rels', relationships(this.links))
    return this.archive.complete('xl/workbook.xml')
  }
}
