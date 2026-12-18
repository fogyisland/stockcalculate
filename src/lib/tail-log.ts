import { promises as fs } from "fs";

export interface LogPage {
  lines: string[];
  total: number;
}

interface IndexedLog {
  size: number;
  ino: bigint | number;
  mtimeMs: number;
  /** Byte start of every complete, non-empty line. */
  offsets: number[];
  /** Bytes after the last newline; a partial line is counted but not indexed. */
  leftover: Buffer;
  /** Last bytes up to `size`, used to detect rewritten-but-larger files. */
  tail: Buffer;
}

interface FileStatLike {
  size: number;
  ino: bigint | number;
  mtimeMs: number;
}

const TAIL_FINGERPRINT_BYTES = 64;
const indexes = new Map<string, IndexedLog>();
const scanChains = new Map<string, Promise<void>>();

function fileKey(file: string): string {
  return process.platform === "win32" ? file.toLowerCase() : file;
}

function emptyIndex(stat: FileStatLike): IndexedLog {
  return {
    size: 0,
    ino: stat.ino,
    mtimeMs: stat.mtimeMs,
    offsets: [],
    leftover: Buffer.alloc(0),
    tail: Buffer.alloc(0),
  };
}

async function readRange(
  handle: fs.FileHandle,
  offset: number,
  length: number,
): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let bytesRead = 0;
  while (bytesRead < length) {
    const result = await handle.read(buffer, bytesRead, length - bytesRead, offset + bytesRead);
    if (result.bytesRead === 0) break;
    bytesRead += result.bytesRead;
  }
  return buffer.subarray(0, bytesRead);
}

async function verifyAppendable(
  handle: fs.FileHandle,
  previous: IndexedLog,
): Promise<boolean> {
  if (previous.tail.length === 0) return true;
  const start = Math.max(0, previous.size - previous.tail.length);
  const check = await readRange(handle, start, previous.size - start);
  return check.equals(previous.tail);
}

async function updateIndex(file: string, key: string): Promise<void> {
  let stat: FileStatLike;
  try {
    const result = await fs.stat(file);
    stat = { size: result.size, ino: result.ino, mtimeMs: result.mtimeMs };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      indexes.delete(key);
      return;
    }
    console.error(`[tail-log] stat failed for ${file}:`, err);
    throw err;
  }

  const previous = indexes.get(key);
  if (previous && stat.size === previous.size && stat.ino === previous.ino) {
    previous.mtimeMs = stat.mtimeMs;
    return;
  }

  const handle = await fs.open(file, "r");
  try {
    let base: IndexedLog | null = null;
    if (previous && stat.size > previous.size && stat.ino === previous.ino) {
      if (await verifyAppendable(handle, previous)) {
        base = previous;
      } else {
        console.warn(`[tail-log] contents changed for ${file}; rescanning from start`);
      }
    }
    const indexed = base ?? emptyIndex(stat);
    const appendSize = stat.size - indexed.size;
    if (appendSize <= 0) {
      indexed.ino = stat.ino;
      indexed.mtimeMs = stat.mtimeMs;
      indexes.set(key, indexed);
      return;
    }

    const newBytes = await readRange(handle, indexed.size, appendSize);
    const buffer = Buffer.concat([indexed.leftover, newBytes]);
    const firstLineStart = indexed.size - indexed.leftover.length;
    let position = 0;
    while (position < buffer.length) {
      const newline = buffer.indexOf(0x0a, position);
      if (newline < 0) break;
      let lineEnd = newline;
      if (lineEnd > position && buffer[lineEnd - 1] === 0x0d) lineEnd -= 1;
      if (lineEnd > position) indexed.offsets.push(firstLineStart + position);
      position = newline + 1;
    }
    indexed.leftover = Buffer.from(buffer.subarray(position));
    indexed.size = indexed.size + newBytes.length;
    indexed.ino = stat.ino;
    indexed.mtimeMs = stat.mtimeMs;
    const combinedTail = Buffer.concat([indexed.tail, newBytes]);
    indexed.tail = Buffer.from(
      combinedTail.subarray(Math.max(0, combinedTail.length - TAIL_FINGERPRINT_BYTES)),
    );
    indexes.set(key, indexed);
  } finally {
    await handle.close();
  }
}

async function scan(file: string, key: string): Promise<void> {
  const previous = scanChains.get(key) ?? Promise.resolve();
  const next = previous.then(() => updateIndex(file, key));
  scanChains.set(key, next);
  try {
    await next;
  } finally {
    if (scanChains.get(key) === next) scanChains.delete(key);
  }
}

/**
 * Return a page of a log without rereading its history. The index is reset if
 * the file is truncated, replaced, or rewritten. Only the requested byte range
 * is decoded.
 */
export async function readIndexedLogPage(
  file: string,
  offset: number,
  limit: number,
): Promise<LogPage> {
  const key = fileKey(file);
  await scan(file, key);
  const indexed = indexes.get(key);
  if (!indexed) return { lines: [], total: 0 };

  const total = indexed.offsets.length + (indexed.leftover.length > 0 ? 1 : 0);
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  const safeLimit = Number.isFinite(limit)
    ? Math.min(500, Math.max(1, Math.floor(limit)))
    : 100;
  if (safeOffset >= total) return { lines: [], total };

  const first = safeOffset < indexed.offsets.length
    ? indexed.offsets[safeOffset]
    : indexed.size - indexed.leftover.length;
  const last = Math.min(total, safeOffset + safeLimit);
  const byteEnd = last < indexed.offsets.length ? indexed.offsets[last] : indexed.size;
  const handle = await fs.open(file, "r");
  try {
    const size = Math.max(0, byteEnd - first);
    const buffer = await readRange(handle, first, size);
    const lines = buffer
      .toString("utf-8")
      .split(/\r?\n/)
      .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
      .filter((line) => line.length > 0)
      .slice(0, safeLimit);
    return { lines, total };
  } finally {
    await handle.close();
  }
}
