declare module "node:zlib" {
  export function inflateSync(data: Uint8Array, options?: unknown): Uint8Array;
  export function deflateSync(
    data: Uint8Array,
    options?: { level?: number },
  ): Uint8Array;
}
