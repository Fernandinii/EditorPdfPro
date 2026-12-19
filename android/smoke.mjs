import assert from 'node:assert/strict'
const list = await (await fetch('http://127.0.0.1:19443/json/list')).json()
const target = list.find((t) => t.url.startsWith('https://appassets.androidplatform.net'))
if (!target) throw Error('No WebView ' + list.length)
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = reject
})
let id = 0
const callbacks = new Map()
ws.onmessage = (e) => {
  const r = JSON.parse(e.data)
  if (r.id) callbacks.get(r.id)(r)
}
function call(method, params) {
  const k = ++id
  return new Promise((resolve, reject) => {
    callbacks.set(k, (r) => {
      callbacks.delete(k)
      if (r.error) reject(r.error)
      else resolve(r.result)
    })
    ws.send(JSON.stringify({ id: k, method, params }))
  })
}
async function evaluate(expression) {
  const r = await call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  })
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}

async function runInPliego() {
  const { request } = await import(
    performance.getEntriesByType('resource').find((x) => x.name.includes('backend-')).name
  )
  const data = new FormData()
  data.set('kind', 'structure')
  const doc = await (await request('open', data)).json()
  const { key, pages } = doc
  const specs = pages.map((p) => ({ src: p.src, w: p.w, h: p.h, items: [], hidden: [], imageEdits: [] }))
  const results = {}
  const test = async (k, f) => {
    try {
      results[k] = await f()
    } catch (e) {
      results[k] = e.message
    }
  }
  await test('tables', async () =>
    (await (await request('tables', { key, src: 1 })).json()).tables.map((t) => [
      t.rows,
      t.cols,
      t.cells.filter((c) => c.text).length,
    ]))
  const original = pages[0].blocks.find((b) => b.text.includes('Una casa'))
  specs[0].hidden = [original.id]
  specs[0].items = [{ ...original, kind: 'text', text: 'Vivienda en Bogotá' }]
  specs[0].imageEdits = [{ id: 'im0', box: [60, 190, 410, 160] }]
  specs[2].fields = {
    'field:responsable': 'Andrés Pérez',
    'field:planos': 'Off',
    'field:modalidad': 'Virtual',
  }
  specs[1].newFields = [{ kind: 'text', name: 'prueba', x: 50, y: 680, w: 160, h: 30, value: 'Nuevo dato' }]
  const reopen = async (bytes, password = '') => {
    const form = new FormData()
    form.set('file', bytes, 'copia.pdf')
    form.set('password', password)
    return (await request('open', form)).json()
  }
  await test('edit', async () => {
    const blob = await (await request('export', { key, pages: specs })).blob()
    const out = await reopen(blob)

    return [
      blob.size,
      out.pages[0].blocks.some((b) => b.text.includes('Bogotá')),
      out.pages[0].images[0],
      out.pages[1].fields.map((f) => f.value),
      out.pages[2].fields.map((f) => f.value),
    ]
  })
  for (const action of [
    'rotate',
    'number',
    'watermark',
    'compress',
    'protect',
    'extract',
    'compare',
    'merge',
  ])
    await test(action, async () => {
      const f = new FormData()
      f.set('key', key)
      f.set('action', action)
      f.set('pages', new Blob([JSON.stringify(specs)]))
      f.set(
        'options',
        JSON.stringify({
          range: '2,1',
          degrees: 90,
          start: 1,
          position: 'right',
          password: 'Clave321',
          text: 'PRUEBA',
          opacity: 0.24,
        }),
      )
      f.set('extra', await (await fetch('/demo.pdf')).blob(), 'demo.pdf')
      const r = await request('tools', f)
      if (action === 'compare') return (await r.json()).total
      const blob = await r.blob()
      const d = await reopen(blob, action === 'protect' ? 'Clave321' : '')
      if (action === 'protect') {
        const secured = await (
          await request('export', {
            key: d.key,
            pages: d.pages.map((p) => ({
              src: p.src,
              w: p.w,
              h: p.h,
              items: [],
              hidden: [],
              imageEdits: [],
            })),
          })
        ).blob()
        results.renewed = (await reopen(secured, 'Clave321')).protected
      }
      return [blob.size, d.pages.length, d.protected, d.pages[0].w, d.pages[0].fields.length]
    })
  await test('ai', async () =>
    (await (await request('ai/catalog', { key })).json()).providers.map((p) => p.id))
  await test('ocr', async () =>
    (await (await request('ocr', { key, src: 3, lang: 'spa+eng', mode: 'foto' })).json()).blocks
      .map((b) => b.text)
      .slice(0, 7))
  await test('duplicate', async () => {
    const blob = await (
      await request('export', {
        key,
        pages: [specs[2], specs[0], { ...specs[0], hidden: [], items: [], imageEdits: [] }, specs[1]],
      })
    ).blob()
    const out = await reopen(blob)
    return out.pages.map((p) => [
      p.blocks.some((b) => b.text.includes('Bogotá')),
      p.images.length,
      p.fields.length,
    ])
  })
  await test('photoEdit', async () => {
    const { blocks } = await (await request('ocr', { key, src: 3, lang: 'spa+eng', mode: 'foto' })).json()
    const title = blocks.find((b) => b.text.includes('Casa'))
    const scan = {
      ...specs[3],
      ocr: 'spa+eng',
      ocrMode: 'foto',
      hidden: [title.id],
      items: [{ ...title, kind: 'text', text: 'Vivienda rural' }],
    }
    const blob = await (await request('export', { key, pages: [scan] })).blob()
    const out = await reopen(blob)
    return [out.pages[0].blocks.map((b) => b.text).slice(0, 5), blob.size]
  })
  for (const format of ['docx', 'xlsx', 'txt', 'png', 'jpg'])
    await test(format, async () => {
      const response = await request('convert', {
        format,
        key,
        pages: specs,
        content: pages.map((p) => p.blocks),
        range: '',
        dpi: 96,
      })
      const blob = await response.blob()
      return [blob.type, blob.size]
    })
  await test('scan', async () => {
    const page = document.createElement('canvas')
    page.width = 1200
    page.height = 1684
    const ctx = page.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, page.width, page.height)
    ctx.fillStyle = '#222'
    ctx.font = 'bold 60px Arial'
    ctx.fillText('Informe de enero', 100, 184)
    ctx.font = '36px Arial'
    ctx.fillText('Se revisaron todos los documentos.', 100, 285)
    const staged = await (
      await request('ocr-images', {
        key,
        pages: [
          {
            src: null,
            w: 600,
            h: 842,
            items: [{ kind: 'image', data: page.toDataURL(), x: 0, y: 0, w: 600, h: 842 }],
          },
        ],
      })
    ).json()
    const src = staged.sources[0]
    const current = staged.document
    const scan = await (await request('ocr', { key: current.key, src, lang: 'spa', mode: 'auto' })).json()
    return [current.pages[src].blank, ...scan.blocks.map((b) => b.text)]
  })
  await test('apply', async () => {
    const f = new FormData()
    f.set('key', key)
    f.set('action', 'compress')
    f.set('pages', new Blob([JSON.stringify(specs)]))
    f.set('options', JSON.stringify({ range: '' }))
    f.set('current', '1')
    f.set('apply', '1')
    const r = await (await request('tools', f)).json()
    return [
      r.document.pages.length,
      r.previous,
      r.document.bytes,
      r.focus,
      r.document.pages[2].fields[0].value,
    ]
  })
  await test('remove', async () => {
    const blob = await (
      await request('export', { key, pages: [{ ...specs[0], imageEdits: [{ id: 'im0', box: null }] }] })
    ).blob()
    const out = await reopen(blob)
    return [out.pages[0].images.length, out.pages[0].blocks.length]
  })
  return results
}

try {
  const result = await evaluate('(' + runInPliego.toString() + ')()')
  console.log(result)
  const r = result
  for (const [name, value] of Object.entries(r))
    assert.notEqual(typeof value, 'string', name + ' falló ' + value)
  assert.deepEqual(r.tables[0].slice(0, 2), [10, 4])
  assert.equal(r.edit[1], true)
  assert.equal(r.edit[2].x, 60)
  assert.equal(r.edit[3][0], 'Nuevo dato')
  assert.equal(r.edit[4][0], 'Andrés Pérez')
  assert.equal(r.remove[0], 0)
  assert.ok(r.remove[1] > 0)
  assert.equal(r.rotate[3] > 800, true)
  assert.equal(r.protect[2], true)
  assert.equal(r.renewed, true)
  assert.equal(r.extract[1], 2)
  assert.equal(r.merge[1], 7)
  assert.ok(r.compare >= 1)
  assert.ok(r.compress[0] < r.edit[0])
  assert.equal(r.apply[0], 4)
  assert.equal(r.apply[4], 'Andrés Pérez')
  assert.equal(r.duplicate.length, 4)
  assert.ok(r.ai.includes('ollama'))
  assert.deepEqual(r.ocr, ['Casa del Valle'])
  assert.deepEqual(r.photoEdit[0], ['Vivienda rural'])
  assert.equal(r.scan[0], false)
  assert.equal(r.scan[1], 'Informe de enero')
  for (const format of ['docx', 'xlsx', 'txt', 'png', 'jpg']) assert.ok(r[format][1] > 1000)
  console.log('Pruebas de Pliego en Android superadas.')
} finally {
  ws.close()
}
