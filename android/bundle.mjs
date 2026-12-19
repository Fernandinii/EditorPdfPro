import { build } from 'vite'
import { copyFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const outDir = resolve('android/.build/www')
await build({
  mode: 'android',
  build: { target: 'es2022', outDir, emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 1500 },
})
const files = {
  'demo.pdf': 'assets/demo.pdf',
  'estructura.pdf': 'assets/estructura.pdf',
  'ocr/eng.traineddata': 'assets/ocr/eng.traineddata',
  'ocr/spa.traineddata': 'assets/ocr/spa.traineddata',
  'ocr/LICENSE': 'assets/ocr/LICENSE',
  'licenses/mupdf.txt': 'node_modules/mupdf/LICENSE',
  'licenses/tesseract-js.txt': 'node_modules/tesseract.js/LICENSE.md',
  'licenses/tesseract-core.txt': 'node_modules/tesseract.js-core/LICENSE',
  'licenses/fflate.txt': 'node_modules/fflate/LICENSE',
  'licenses/react.txt': 'node_modules/react/LICENSE',
  'licenses/react-dom.txt': 'node_modules/react-dom/LICENSE',
  'licenses/scheduler.txt': 'node_modules/scheduler/LICENSE',
  'licenses/lucide.txt': 'node_modules/lucide-react/LICENSE',
  'licenses/inter.txt': 'node_modules/@fontsource-variable/inter/LICENSE',
  'licenses/wasm-feature-detect.txt': 'node_modules/wasm-feature-detect/LICENSE',
  'ocr/worker.min.js': 'node_modules/tesseract.js/dist/worker.min.js',
  'ocr/tesseract-core-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js',
  'ocr/tesseract-core-simd-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'wasm/pdf_wasm_bg.wasm': 'src/wasm/pkg/pdf_wasm_bg.wasm',
}
await mkdir(resolve(outDir, 'ocr'), { recursive: true })
await mkdir(resolve(outDir, 'wasm'), { recursive: true })
await mkdir(resolve(outDir, 'licenses'), { recursive: true })
for (const [dest, src] of Object.entries(files)) await copyFile(src, resolve(outDir, dest))
