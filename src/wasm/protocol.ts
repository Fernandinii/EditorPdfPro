export type PreprocessMode = 'paper' | 'photo'

export type TextDiffChange = {
  type: 'added' | 'removed' | 'equal'
  text: string
}

export type TextDiffResult = {
  changes: TextDiffChange[]
  added: string[]
  removed: string[]
  equal: string[]
  summary: {
    added: number
    removed: number
    equal: number
    total: number
  }
}

export type WorkerRequest =
  | {
      id: number
      type: 'preprocess'
      rgba: ArrayBuffer
      width: number
      height: number
      mode: PreprocessMode
    }
  | {
      id: number
      type: 'compress'
      rgba: ArrayBuffer
      width: number
      height: number
      quality: number
      maxDim: number
    }
  | { id: number; type: 'diff'; textA: string; textB: string }

export type WorkerResponse =
  | { id: number; ok: true; result: ArrayBuffer | string }
  | { id: number; ok: false; error: string }
