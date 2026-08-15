import { deflateSync, inflateSync } from "node:zlib";

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Synchronous zlib on large images can exceed the Workers CPU/memory budget
// and get the request killed (Cloudflare returns a 503 HTML error page).
// Skip optimization for files above this size.
const MAX_OPTIMIZE_BYTES = 2 * 1024 * 1024;

// Ancillary chunks we keep (color profile / gamma / physical size / transparency).
// Everything else (tEXt, iTXt, zTXt, tIME, eXIf, ...) is stripped losslessly.
const KEEP_CHUNKS = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "gAMA", "sRGB", "cHRM", "sBIT", "pHYs"]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface Chunk {
  type: string;
  data: Uint8Array;
}

function isPng(input: Uint8Array): boolean {
  if (input.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (input[i] !== PNG_SIG[i]) return false;
  }
  return true;
}

function parsePng(input: Uint8Array): { chunks: Chunk[]; animated: boolean } | null {
  const chunks: Chunk[] = [];
  let animated = false;
  let offset = 8;

  while (offset + 12 <= input.length) {
    const length = (input[offset] << 24) | (input[offset + 1] << 16) | (input[offset + 2] << 8) | input[offset + 3];
    const type = String.fromCharCode(input[offset + 4], input[offset + 5], input[offset + 6], input[offset + 7]);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > input.length) return null;

    chunks.push({ type, data: input.slice(dataStart, dataEnd) });
    if (type === "acTL") animated = true;
    if (type === "IEND") break;
    offset = dataEnd + 4;
  }

  return { chunks, animated };
}

function serializePng(chunks: Chunk[]): Uint8Array {
  const parts: Uint8Array[] = [PNG_SIG];

  for (const chunk of chunks) {
    const lenBuf = new Uint8Array(4);
    lenBuf[0] = (chunk.data.length >>> 24) & 0xff;
    lenBuf[1] = (chunk.data.length >>> 16) & 0xff;
    lenBuf[2] = (chunk.data.length >>> 8) & 0xff;
    lenBuf[3] = chunk.data.length & 0xff;

    const typeBytes = new Uint8Array(4);
    for (let i = 0; i < 4; i++) typeBytes[i] = chunk.type.charCodeAt(i);

    const crcInput = new Uint8Array(4 + chunk.data.length);
    crcInput.set(typeBytes, 0);
    crcInput.set(chunk.data, 4);
    const crc = crc32(crcInput);

    const crcBuf = new Uint8Array(4);
    crcBuf[0] = (crc >>> 24) & 0xff;
    crcBuf[1] = (crc >>> 16) & 0xff;
    crcBuf[2] = (crc >>> 8) & 0xff;
    crcBuf[3] = crc & 0xff;

    parts.push(lenBuf, typeBytes, chunk.data, crcBuf);
  }

  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

export interface OptimizeResult {
  blob: Blob;
  optimized: boolean;
}

export async function optimizeLossless(file: Blob): Promise<OptimizeResult> {
  try {
    const input = new Uint8Array(await file.arrayBuffer());
    if (!isPng(input)) {
      return { blob: file, optimized: false };
    }
    if (input.byteLength > MAX_OPTIMIZE_BYTES) {
      return { blob: file, optimized: false };
    }

    const parsed = parsePng(input);
    if (!parsed || parsed.animated) {
      return { blob: file, optimized: false };
    }

    const idatParts: Uint8Array[] = [];
    const kept: Chunk[] = [];
    let idatBytes = 0;
    for (const chunk of parsed.chunks) {
      if (chunk.type === "IDAT") {
        idatParts.push(chunk.data);
        idatBytes += chunk.data.length;
      } else if (KEEP_CHUNKS.has(chunk.type)) {
        kept.push(chunk);
      }
    }
    if (!idatParts.length) {
      return { blob: file, optimized: false };
    }

    const idat = new Uint8Array(idatBytes);
    let pos = 0;
    for (const part of idatParts) {
      idat.set(part, pos);
      pos += part.length;
    }

    let raw: Uint8Array;
    try {
      raw = inflateSync(idat);
    } catch {
      return { blob: file, optimized: false };
    }

    const recompressed = deflateSync(raw, { level: 6 });
    if (recompressed.byteLength >= idatBytes) {
      return { blob: file, optimized: false };
    }

    const outChunks: Chunk[] = [];
    let inserted = false;
    for (const chunk of kept) {
      if (chunk.type === "IEND" && !inserted) {
        outChunks.push({ type: "IDAT", data: recompressed });
        inserted = true;
      }
      outChunks.push(chunk);
    }
    if (!inserted) {
      outChunks.push({ type: "IDAT", data: recompressed });
    }

    const output = serializePng(outChunks);
    if (output.byteLength >= input.byteLength) {
      return { blob: file, optimized: false };
    }

    return {
      blob: new Blob([output], { type: "image/png" }),
      optimized: true,
    };
  } catch {
    return { blob: file, optimized: false };
  }
}
