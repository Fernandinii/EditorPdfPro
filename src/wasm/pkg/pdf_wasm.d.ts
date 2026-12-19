/* tslint:disable */
/* eslint-disable */

/**
 * Redimensiona si supera `max_dim` y codifica la imagen RGBA como JPEG.
 */
export function compress_image_rgba(rgba: Uint8Array | number[], width: number, height: number, quality: number, max_dim: number): Uint8Array;

/**
 * Compara dos textos línea a línea y devuelve un JSON con los cambios.
 */
export function fast_text_diff(text_a: string, text_b: string): string;

/**
 * Mejora una imagen RGBA para OCR. Devuelve un buffer RGBA del mismo tamaño.
 */
export function preprocess_scan(rgba: Uint8Array | number[], width: number, height: number, mode: string): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly compress_image_rgba: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly fast_text_diff: (a: number, b: number, c: number, d: number) => [number, number];
    readonly preprocess_scan: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
