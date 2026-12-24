import {inflateSync} from 'fflate';
import JSZip from 'jszip';

export interface FastZipArchive {
  keys(): string[];
  findPath(targetPath: string): string | null;
  readUint8Array(targetPath: string): Promise<Uint8Array | null>;
  readText(targetPath: string): Promise<string | null>;
  readBlob(targetPath: string, mimeType: string): Promise<Blob | null>;
}

interface CentralDirEntry {
  name: string;
  isDir: boolean;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const utf8Decoder = new TextDecoder('utf-8');

function safeDecodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeZipLookup(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '');
}

function buildFastZipFromJsZip(zip: JSZip): FastZipArchive {
  const exactMap = new Map<string, JSZip.JSZipObject>();
  const lowerMap = new Map<string, JSZip.JSZipObject>();
  const fileKeys: string[] = [];

  for (const [key, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    fileKeys.push(key);
    const norm = normalizeZipLookup(key);
    exactMap.set(norm, entry);
    lowerMap.set(norm.toLowerCase(), entry);
    const decodedLower = safeDecodePath(norm).toLowerCase();
    if (!lowerMap.has(decodedLower)) {
      lowerMap.set(decodedLower, entry);
    }
  }

  const resolve = (targetPath: string): JSZip.JSZipObject | null => {
    if (!targetPath) return null;
    const norm = normalizeZipLookup(targetPath);
    const decoded = safeDecodePath(norm);
    return (
      exactMap.get(norm) ||
      exactMap.get(decoded) ||
      lowerMap.get(norm.toLowerCase()) ||
      lowerMap.get(decoded.toLowerCase()) ||
      null
    );
  };

  return {
    keys: () => fileKeys,
    findPath: (targetPath) => resolve(targetPath)?.name ?? null,
    readUint8Array: async (targetPath) => {
      const entry = resolve(targetPath);
      if (!entry) return null;
      return await entry.async('uint8array');
    },
    readText: async (targetPath) => {
      const entry = resolve(targetPath);
      if (!entry) return null;
      return await entry.async('text');
    },
    readBlob: async (targetPath, mimeType) => {
      const entry = resolve(targetPath);
      if (!entry) return null;
      const bytes = await entry.async('uint8array');
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return new Blob([copy], {type: mimeType});
    },
  };
}

/**
 * O(N)-header lazy ZIP reader backed by `fflate.inflateSync`.
 * Opens EPUB archives without decompressing untouched chapters or images upfront,
 * falling back transparently to JSZip only for ZIP64 or non-DEFLATE/STORE archives.
 */
export async function openFastZip(buffer: ArrayBuffer): Promise<FastZipArchive> {
  const bytes = new Uint8Array(buffer);
  const len = bytes.length;
  if (len < 22) {
    const zip = await JSZip.loadAsync(buffer);
    return buildFastZipFromJsZip(zip);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (0x06054b50) near end of buffer
  const minEocdOffset = Math.max(0, len - 65557);
  let eocdOffset = -1;
  for (let i = len - 22; i >= minEocdOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06 &&
      view.getUint16(i + 20, true) === len - (i + 22)
    ) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    const zip = await JSZip.loadAsync(buffer);
    return buildFastZipFromJsZip(zip);
  }

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  // Guard ZIP64 or multi-disk archives with JSZip fallback
  if (
    diskNumber !== 0 ||
    cdDisk !== 0 ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    cdOffset + cdSize > eocdOffset
  ) {
    const zip = await JSZip.loadAsync(buffer);
    return buildFastZipFromJsZip(zip);
  }

  const exactMap = new Map<string, CentralDirEntry>();
  const lowerMap = new Map<string, CentralDirEntry>();
  const fileKeys: string[] = [];

  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let parsedEntries = 0;

  while (cursor + 46 <= cdEnd && parsedEntries < totalEntries) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      const zip = await JSZip.loadAsync(buffer);
      return buildFastZipFromJsZip(zip);
    }

    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const fileNameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > cdEnd) {
      const zip = await JSZip.loadAsync(buffer);
      return buildFastZipFromJsZip(zip);
    }

    const name = utf8Decoder.decode(bytes.subarray(nameStart, nameEnd));
    const isDir = name.endsWith('/');
    if (!isDir) {
      const entry: CentralDirEntry = {
        name,
        isDir,
        method,
        flags,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      };
      fileKeys.push(name);
      const norm = normalizeZipLookup(name);
      exactMap.set(norm, entry);
      lowerMap.set(norm.toLowerCase(), entry);
      const decodedLower = safeDecodePath(norm).toLowerCase();
      if (!lowerMap.has(decodedLower)) {
        lowerMap.set(decodedLower, entry);
      }
    }

    cursor = nameEnd + extraLen + commentLen;
    parsedEntries++;
  }

  let lazyJsZipPromise: Promise<FastZipArchive> | null = null;
  const getJsZipFallback = (): Promise<FastZipArchive> => {
    if (!lazyJsZipPromise) {
      lazyJsZipPromise = JSZip.loadAsync(buffer).then(buildFastZipFromJsZip);
    }
    return lazyJsZipPromise;
  };

  const resolve = (targetPath: string): CentralDirEntry | null => {
    if (!targetPath) return null;
    const norm = normalizeZipLookup(targetPath);
    const decoded = safeDecodePath(norm);
    return (
      exactMap.get(norm) ||
      exactMap.get(decoded) ||
      lowerMap.get(norm.toLowerCase()) ||
      lowerMap.get(decoded.toLowerCase()) ||
      null
    );
  };

  const extractBytes = async (targetPath: string): Promise<Uint8Array | null> => {
    const entry = resolve(targetPath);
    if (!entry) return null;

    if ((entry.flags & 0x01) !== 0 || (entry.method !== 0 && entry.method !== 8)) {
      const fallback = await getJsZipFallback();
      return await fallback.readUint8Array(targetPath);
    }

    const lfh = entry.localHeaderOffset;
    if (lfh + 30 > len || view.getUint32(lfh, true) !== 0x04034b50) {
      const fallback = await getJsZipFallback();
      return await fallback.readUint8Array(targetPath);
    }

    const localNameLen = view.getUint16(lfh + 26, true);
    const localExtraLen = view.getUint16(lfh + 28, true);
    const dataStart = lfh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;

    if (dataStart < 0 || dataEnd > len) {
      const fallback = await getJsZipFallback();
      return await fallback.readUint8Array(targetPath);
    }

    const compressedSlice = bytes.subarray(dataStart, dataEnd);
    if (entry.method === 0) {
      return compressedSlice;
    }

    try {
      const out =
        entry.uncompressedSize > 0
          ? inflateSync(compressedSlice, {out: new Uint8Array(entry.uncompressedSize)})
          : inflateSync(compressedSlice);
      return out;
    } catch {
      const fallback = await getJsZipFallback();
      return await fallback.readUint8Array(targetPath);
    }
  };

  return {
    keys: () => fileKeys,
    findPath: (targetPath) => resolve(targetPath)?.name ?? null,
    readUint8Array: extractBytes,
    readText: async (targetPath) => {
      const data = await extractBytes(targetPath);
      return data ? utf8Decoder.decode(data) : null;
    },
    readBlob: async (targetPath, mimeType) => {
      const data = await extractBytes(targetPath);
      if (!data) return null;
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      return new Blob([copy], {type: mimeType});
    },
  };
}
