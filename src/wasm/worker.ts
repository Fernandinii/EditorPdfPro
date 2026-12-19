import init, { compress_image_rgba, fast_text_diff, preprocess_scan } from './pkg/pdf_wasm.js'
import type { WorkerRequest, WorkerResponse } from './protocol'

type WorkerScope = {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void
}

const scope = self as unknown as WorkerScope
const wasmUrl = `${import.meta.env.BASE_URL}wasm/pdf_wasm_bg.wasm`
let initialized: Promise<void> | undefined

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

function transferable(bytes: Uint8Array): ArrayBuffer {
  const copy = bytes.slice()
  return copy.buffer as ArrayBuffer
}

scope.onmessage = async (event) => {
  const request = event.data
  try {
    await initialise()
    if (request.type === 'preprocess') {
      const output = preprocess_scan(
        new Uint8Array(request.rgba),
        request.width,
        request.height,
        request.mode,
      )
      const result = transferable(output)
      scope.postMessage({ id: request.id, ok: true, result }, [result])
    } else if (request.type === 'compress') {
      const output = compress_image_rgba(
        new Uint8Array(request.rgba),
        request.width,
        request.height,
        request.quality,
        request.maxDim,
      )
      const result = transferable(output)
      scope.postMessage({ id: request.id, ok: true, result }, [result])
    } else {
      const result = fast_text_diff(request.textA, request.textB)
      scope.postMessage({ id: request.id, ok: true, result })
    }
  } catch (error) {
    scope.postMessage({
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
