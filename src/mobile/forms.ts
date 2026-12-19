import { Matrix, Rect, PDFPage, PDFWidget } from 'mupdf'
import type { Field } from '../model'

function option(widget: PDFWidget) {
  let key = ''
  widget
    .getObject()
    .get('AP', 'N')
    .forEach((_, name) => {
      if (name !== 'Off') key = String(name)
    })
  return key || 'Yes'
}

export function fields(page: PDFPage) {
  const result = new Map<string, Field>()
  for (const widget of page.getWidgets()) {
    const name = widget.getName()
    const kind =
      widget.isText() && !widget.isPassword()
        ? 'text'
        : widget.isRadioButton()
          ? 'radio'
          : widget.isCheckbox()
            ? 'checkbox'
            : widget.isComboBox()
              ? 'combo'
              : widget.isListBox()
                ? 'list'
                : 'unsupported'
    const [x, y, r, b] = widget.getBounds()
    const area = { x, y, w: r - x, h: b - y }
    const flags = widget.getFieldFlags()
    const field: Field = result.get(name) ?? {
      ...area,
      id: 'field:' + name,
      name,
      label: widget.getLabel() || name,
      kind,
      value: kind === 'unsupported' ? '' : widget.getValue() || '',
      options: widget.isChoice() ? widget.getOptions() : [],
      readOnly: widget.isReadOnly() || kind === 'unsupported',
      required: !!(flags & 2),
      multiline: widget.isMultiline(),
      maxLength: widget.getMaxLen() || 0,
      editable: widget.isComboBox() && !!(flags & PDFWidget.CH_FIELD_IS_EDIT),
      boxes: [],
      reason: kind === 'unsupported' ? 'Este tipo de campo requiere otro lector de PDF.' : '',
    }
    const choice = widget.isCheckbox() || widget.isRadioButton() ? option(widget) : ''
    if (choice && !field.options.includes(choice)) field.options.push(choice)
    field.boxes!.push({ ...area, option: choice })
    result.set(name, field)
  }
  return Array.from(result.values())
}

function addField(page: PDFPage, f: Field) {
  const doc = page._doc
  const root = doc.getTrailer().get('Root')
  if (root.get('AcroForm').isNull()) root.put('AcroForm', doc.addObject({ Fields: [] }))
  const form = root.get('AcroForm')
  if (form.get('Fields').isNull()) form.put('Fields', [])
  const object = page.getObject()
  if (object.get('Annots').isNull()) object.put('Annots', [])
  const rect = Rect.transform([f.x, f.y, f.x + f.w, f.y + f.h], Matrix.invert(page.getTransform()))
  const w = rect[2] - rect[0],
    h = rect[3] - rect[1]
  const check = f.kind === 'checkbox'
  const on = !!f.value && f.value !== 'Off'
  const stream = (s: string) =>
    doc.addStream(s, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h], Resources: {} })
  const border =
    '0.95 0.97 1 rg 0 0 ' +
    w +
    ' ' +
    h +
    ' re f 0.25 0.36 0.58 RG 0.5 0.5 ' +
    (w - 1) +
    ' ' +
    (h - 1) +
    ' re S'
  const data: any = {
    Type: 'Annot',
    Subtype: 'Widget',
    P: object,
    Rect: rect,
    F: 4,
    FT: check ? 'Btn' : 'Tx',
    T: doc.newString(f.name),
    TU: doc.newString(f.label || f.name),
    Ff: (f.multiline ? 4096 : 0) | (f.required ? 2 : 0),
    MK: { BC: [0.25, 0.36, 0.58], BG: [0.95, 0.97, 1] },
    BS: { W: 1, S: 'S' },
  }
  if (check) {
    data.AS = data.V = on ? 'Yes' : 'Off'
    data.AP = {
      N: {
        Off: stream(border),
        Yes: stream(
          border + ' 2 w 2 2 m ' + (w - 2) + ' ' + (h - 2) + ' l S 2 ' + (h - 2) + ' m ' + (w - 2) + ' 2 l S',
        ),
      },
    }
  } else {
    if (form.get('DR').isNull()) form.put('DR', {})
    if (form.get('DR', 'Font').isNull()) form.get('DR').put('Font', {})
    form
      .get('DR', 'Font')
      .put(
        'PliegoHelv',
        doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }),
      )
    data.DA = doc.newString('/PliegoHelv 11 Tf 0 g')
    data.V = doc.newString(f.value || '')
  }
  const ref = doc.addObject(data)
  object.get('Annots').push(ref)
  form.get('Fields').push(ref)
}

export function applyFields(page: PDFPage, updates?: Record<string, string>, added?: Field[]) {
  if (updates)
    for (const widget of page.getWidgets()) {
      const value = updates['field:' + widget.getName()]
      if (value === undefined || widget.isReadOnly()) continue
      if (widget.isText() && !widget.setTextValue(value))
        throw Error('Revisa el valor de ' + widget.getName())
      if (widget.isChoice() && !widget.setChoiceValue(value))
        throw Error('Revisa la opción de ' + widget.getName())
      if (widget.isRadioButton() && value === option(widget) && widget.getValue() !== value) widget.toggle()
      if (widget.isCheckbox() && (widget.getValue() === 'Off') !== (value === 'Off' || !value))
        widget.toggle()
      widget.update()
    }
  for (const field of added || []) addField(page, field)
  if (updates || added?.length) page.update()
}
