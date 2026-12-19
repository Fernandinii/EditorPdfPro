import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const outDir = resolve(root, process.argv[2] || 'dist')
const files = {
  'ocr/eng.traineddata': 'assets/ocr/eng.traineddata',
  'ocr/spa.traineddata': 'assets/ocr/spa.traineddata',
  'ocr/LICENSE': 'assets/ocr/LICENSE',
  'ocr/worker.min.js': 'node_modules/tesseract.js/dist/worker.min.js',
  'ocr/tesseract-core-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js',
  'ocr/tesseract-core-simd-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'wasm/pdf_wasm_bg.wasm': 'src/wasm/pkg/pdf_wasm_bg.wasm',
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
}
for (const [dest, src] of Object.entries(files)) {
  const target = resolve(outDir, dest)
  await mkdir(dirname(target), { recursive: true })
  await copyFile(resolve(root, src), target)
}
console.log(`Copiados ${Object.keys(files).length} archivos a ${outDir}`)
