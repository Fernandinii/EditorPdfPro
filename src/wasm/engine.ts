import init, { compress_image_rgba, fast_text_diff, preprocess_scan } from './pkg/pdf_wasm.js'
import type {
  PreprocessMode,
  TextDiffChange,
  TextDiffResult,
  WorkerRequest,
  WorkerResponse,
} from './protocol'

export type { PreprocessMode, TextDiffChange, TextDiffResult } from './protocol'

type RgbaInput = Uint8Array | Uint8ClampedArray
type WorkerPending = {
  resolve: (response: WorkerResponse) => void
  reject: (error: Error) => void
}

let initialized: Promise<void> | undefined
const wasmUrl = `${import.meta.env.BASE_URL}wasm/pdf_wasm_bg.wasm`

let worker: Worker | undefined
let workerUnavailable = false
let workerRequest = 0
const workerPending = new Map<number, WorkerPending>()

function initialise(): Promise<void> {
  if (!initialized) {
    initialized = init({ module_or_path: wasmUrl })
      .then(() => undefined)
      .catch((error) => {
        initialized = undefined
        throw error
      })
  }
  return initialized
}

function disableWorker(error = new Error('Worker no disponible.')) {
  const active = worker
  worker = undefined
  workerUnavailable = true
  try {
    active?.terminate()
  } catch {
    // The worker may already be terminated.
  }
  for (const pending of workerPending.values()) pending.reject(error)
  workerPending.clear()
}

function startWorker(): Worker | undefined {
  if (workerUnavailable || typeof Worker === 'undefined') return undefined
  if (worker) return worker
  try {
    const created = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'pdf-wasm',
    })
    created.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const response = event.data
      const pending = workerPending.get(response.id)
      if (!pending) return
      workerPending.delete(response.id)
      if (response.ok) pending.resolve(response)
      else pending.reject(new Error(response.error))
    }
    created.onerror = () => disableWorker(new Error('El worker de PDF falló.'))
    created.onmessageerror = () => disableWorker(new Error('El worker de PDF devolvió un mensaje inválido.'))
    worker = created
  } catch {
    workerUnavailable = true
  }
  return worker
}

function callWorker(build: (id: number) => WorkerRequest, transfer: Transferable[] = []): Promise<WorkerResponse> {
  const active = startWorker()
  if (!active) return Promise.reject(new Error('Worker no disponible.'))
  const id = ++workerRequest
  return new Promise((resolve, reject) => {
    workerPending.set(id, { resolve, reject })
    try {
      active.postMessage(build(id), transfer)
    } catch (error) {
      workerPending.delete(id)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

function bytes(rgba: RgbaInput): Uint8Array {
  return rgba instanceof Uint8Array ? rgba : new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength)
}

function transferInput(input: Uint8Array): ArrayBuffer {
  const copy = input.slice()
  return copy.buffer as ArrayBuffer
}

function validSize(width: number, height: number): boolean {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
}

function parseDiff(value: string): TextDiffResult {
  const parsed = JSON.parse(value) as TextDiffResult
  if (!parsed || !Array.isArray(parsed.changes) || !parsed.summary) throw new Error('Respuesta inválida')
  return parsed
}

export async function wasmReady(): Promise<boolean> {
  try {
    await initialise()
    return true
  } catch {
    return false
  }
}

async function preprocessMain(
  input: Uint8Array,
  width: number,
  height: number,
  mode: PreprocessMode,
): Promise<Uint8Array> {
  try {
    await initialise()
    const output = preprocess_scan(input, width, height, mode)
    return output.length === width * height * 4 ? output : input
  } catch {
    return input
  }
}

export async function preprocessScan(
  rgba: RgbaInput,
  width: number,
  height: number,
  mode: PreprocessMode,
): Promise<Uint8Array> {
  const input = bytes(rgba)
  if (!validSize(width, height)) return input
  try {
    const buffer = transferInput(input)
    const response = await callWorker(
      (id) => ({ id, type: 'preprocess', rgba: buffer, width, height, mode }),
      [buffer],
    )
    if (!response.ok || !(response.result instanceof ArrayBuffer)) throw new Error('Worker inválido')
    const output = new Uint8Array(response.result)
    if (output.length !== width * height * 4) throw new Error('Resultado inválido')
    return output
  } catch {
    disableWorker()
  }
  return preprocessMain(input, width, height, mode)
}

async function compressMain(
  input: Uint8Array,
  width: number,
  height: number,
  quality: number,
  maxDim: number,
): Promise<Uint8Array | null> {
  try {
    await initialise()
    const output = compress_image_rgba(input, width, height, quality, maxDim)
    return output.length ? output : null
  } catch {
    return null
  }
}

export async function compressImageRgba(
  rgba: RgbaInput,
  width: number,
  height: number,
  quality: number,
  maxDim: number,
): Promise<Uint8Array | null> {
  const input = bytes(rgba)
  if (!validSize(width, height)) return null
  try {
    const buffer = transferInput(input)
    const response = await callWorker(
      (id) => ({ id, type: 'compress', rgba: buffer, width, height, quality, maxDim }),
      [buffer],
    )
    if (!response.ok || !(response.result instanceof ArrayBuffer)) throw new Error('Worker inválido')
    return response.result.byteLength ? new Uint8Array(response.result) : null
  } catch {
    disableWorker()
  }
  return compressMain(input, width, height, quality, maxDim)
}

function fallbackDiff(textA: string, textB: string): TextDiffResult {
  const split = (text: string) => {
    if (!text) return []
    const lines = text.replace(/\r\n/g, '\n').split('\n')
    if (lines.at(-1) === '') lines.pop()
    return lines
  }
  const a = split(textA)
  const b = split(textB)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const equal = [...a.slice(0, start), ...a.slice(endA)]
  const removed = a.slice(start, endA)
  const added = b.slice(start, endB)
  const changes: TextDiffChange[] = [
    ...a.slice(0, start).map((text) => ({ type: 'equal' as const, text })),
    ...removed.map((text) => ({ type: 'removed' as const, text })),
    ...added.map((text) => ({ type: 'added' as const, text })),
    ...a.slice(endA).map((text) => ({ type: 'equal' as const, text })),
  ]
  return {
    changes,
    added,
    removed,
    equal,
    summary: { added: added.length, removed: removed.length, equal: equal.length, total: changes.length },
  }
}

async function diffMain(textA: string, textB: string): Promise<TextDiffResult> {
  try {
    await initialise()
    return parseDiff(fast_text_diff(textA, textB))
  } catch {
    return fallbackDiff(textA, textB)
  }
}

export async function fastTextDiff(textA: string, textB: string): Promise<TextDiffResult> {
  try {
    const response = await callWorker((id) => ({ id, type: 'diff', textA, textB }))
    if (!response.ok || typeof response.result !== 'string') throw new Error('Worker inválido')
    return parseDiff(response.result)
  } catch {
    disableWorker()
  }
  return diffMain(textA, textB)
}
