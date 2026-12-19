/* Loaded before the editor, only inside the signed Android package. */
(() => {
  'use strict'
  const files = window.PliegoAndroid
  const ai = window.PliegoAi
  if (!files || !ai) return
  document.documentElement.classList.add('android')

  const partSize = 192 * 1024
  const readPart = blob => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('No se pudo leer la copia.'))
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1))
    reader.readAsDataURL(blob)
  })
  let pending = null
  window.pliegoSaved = status => {
    const done = pending
    pending = null
    if (done) done(status)
  }
  window.pliegoSave = async (blob, name) => {
    if (pending || !files.beginExport(blob.size)) {
      throw new Error('Espera a que termine el guardado y revisa el espacio disponible.')
    }
    const result = new Promise(resolve => { pending = resolve })
    try {
      for (let i = 0; i < blob.size; i += partSize) {
        if (!files.appendExport(await readPart(blob.slice(i, i + partSize)))) {
          throw new Error('No se pudo preparar el archivo. Revisa el espacio disponible.')
        }
      }
      if (!files.finishExport(name)) throw new Error('No se pudo abrir el selector de destino.')
    } catch (error) {
      files.abortExport()
      pending = null
      throw error
    }
    const status = await result
    if (status === 'error') throw new Error('No se pudo escribir el archivo en la ubicación elegida.')
    return status === 'saved'
  }

  // Keep downloads from tools that still use the browser's standard anchor API.
  document.addEventListener('click', event => {
    const anchor = event.target.closest?.('a[download]')
    if (!anchor || !anchor.href.startsWith('blob:' + location.origin + '/')) return
    event.preventDefault()
    fetch(anchor.href).then(res => res.blob())
      .then(blob => window.pliegoSave(blob, anchor.download))
      .catch(error => window.alert(error.message))
  }, true)

  const waiting = new Map()
  let requestId = 0
  window.pliegoReply = (id, status, data) => {
    const handle = waiting.get(id)
    if (handle) handle(status, data)
  }
  window.pliegoHttp = (url, init = {}) => new Promise((resolve, reject) => {
    const id = ++requestId
    const signal = init.signal
    const abort = () => {
      waiting.delete(id)
      ai.cancel(id)
      reject(new DOMException('Solicitud cancelada.', 'AbortError'))
    }
    if (signal?.aborted) return abort()
    const headers = {}
    new Headers(init.headers).forEach((value, key) => { headers[key] = value })
    const method = (init.method || 'GET').toUpperCase()
    signal?.addEventListener('abort', abort, { once: true })
    const clear = () => {
      signal?.removeEventListener('abort', abort)
      waiting.delete(id)
    }
    waiting.set(id, (status, data) => {
      clear()
      if (!status) return reject(new Error('No se pudo conectar con el proveedor de IA.'))
      try {
        const raw = atob(data)
        const bytes = new Uint8Array(raw.length)
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
        resolve(new Response(bytes.length ? bytes : null, { status, headers: { 'Content-Type': 'application/json' } }))
      } catch (error) { reject(error) }
    })
    try {
      if (!ai.request(id, String(url), method, JSON.stringify(headers), init.body || '')) {
        throw new Error('Revisa la dirección, el modelo y el tamaño de la consulta.')
      }
    } catch (error) {
      clear()
      reject(error)
    }
  })

  window.pliegoBack = () => {
    const find = selector => document.querySelector(selector)
    if (pending || find('.shade.busy')) return true
    const dialog = find('[role="dialog"]')
    const studio = find('.assistant')
    const assistant = studio?.getClientRects().length ? studio : null
    if (dialog || assistant || find('.menu, .findBar, .paper textarea')) {
      const target = dialog || assistant || document.body
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      return true
    }
    if (matchMedia('(max-width: 860px)').matches) {
      const hide = find('.inspector .sideTitle button, .pages .sideTitle button')
      if (hide) {
        hide.click()
        return true
      }
    }
    const preview = find('.preview.selectedTool')
    if (preview) {
      preview.click()
      return true
    }
    if (find('.paper .object.selected')) {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      return true
    }
    return false
  }
})()
