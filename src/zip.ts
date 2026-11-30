export interface ZipEntry {
  start: number;
  compressedSize: number;
  size: number;
  method: number;
  checksum: number;
}

export interface Archive {
  blob: Blob;
  entries: Map<string, ZipEntry>;
}

const decoder = new TextDecoder('utf-8', { fatal: true });
const MiB = 1024 * 1024;
const maxEntry = 64 * MiB;
export const maxArchiveBytes = 512 * MiB;
const maxExpanded = 900 * MiB;
const footerSize = 22;
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});

export function safePath(path: string): boolean {
  return path.length > 0 && !/[\\:\u0000-\u001f\u007f]/.test(path) &&
    path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

function ensure(condition: unknown): asserts condition {
  if (!condition) throw new Error('ساختار ZIP نامعتبر یا پشتیبانی‌نشده است.');
}

async function read(blob: Blob, start: number, length: number): Promise<DataView> {
  return new DataView(await blob.slice(start, start + length).arrayBuffer());
}

export async function openZip(blob: Blob): Promise<Archive> {
  ensure(blob.size >= footerSize && blob.size <= maxArchiveBytes);
  const tailStart = Math.max(0, blob.size - footerSize - 65535);
  const tail = await read(blob, tailStart, blob.size - tailStart);
  let footer = tail.byteLength - footerSize;
  while (footer >= 0) {
    if (tail.getUint32(footer, true) === 0x06054b50 &&
        footer + footerSize + tail.getUint16(footer + 20, true) === tail.byteLength) break;
    footer--;
  }
  ensure(footer >= 0 && tail.getUint16(footer + 4, true) === 0 &&
    tail.getUint16(footer + 6, true) === 0);
  const count = tail.getUint16(footer + 10, true);
  ensure(count > 0 && count < 65535 && count === tail.getUint16(footer + 8, true));
  const size = tail.getUint32(footer + 12, true);
  const offset = tail.getUint32(footer + 16, true);
  ensure(size <= 20 * MiB && offset + size === tailStart + footer);
  const directory = await read(blob, offset, size);
  const entries = new Map<string, ZipEntry>();
  const ranges: Array<{ start: number; end: number }> = [];
  const paths = new Set<string>();
  let cursor = 0;
  let expanded = 0;
  for (let index = 0; index < count; index++) {
    ensure(cursor + 46 <= directory.byteLength && directory.getUint32(cursor, true) === 0x02014b50);
    const flags = directory.getUint16(cursor + 8, true);
    const method = directory.getUint16(cursor + 10, true);
    const checksum = directory.getUint32(cursor + 16, true);
    const compressedSize = directory.getUint32(cursor + 20, true);
    const uncompressedSize = directory.getUint32(cursor + 24, true);
    const nameLength = directory.getUint16(cursor + 28, true);
    const recordSize = 46 + nameLength + directory.getUint16(cursor + 30, true) +
      directory.getUint16(cursor + 32, true);
    const headerStart = directory.getUint32(cursor + 42, true);
    ensure(cursor + recordSize <= directory.byteLength && headerStart + 30 <= offset &&
      (flags & 0x2041) === 0 && directory.getUint16(cursor + 34, true) === 0 &&
      (method === 0 || method === 8) && uncompressedSize <= maxEntry &&
      (method !== 0 || compressedSize === uncompressedSize));
    const name = decoder.decode(new Uint8Array(directory.buffer, cursor + 46, nameLength));
    const isDirectory = name.endsWith('/');
    ensure(safePath(isDirectory ? name.slice(0, -1) : name) && !paths.has(name));
    paths.add(name);
    const header = await read(blob, headerStart, 30 + nameLength);
    ensure(header.byteLength === 30 + nameLength && header.getUint32(0, true) === 0x04034b50 &&
      header.getUint16(6, true) === flags && header.getUint16(8, true) === method &&
      header.getUint16(26, true) === nameLength &&
      decoder.decode(new Uint8Array(header.buffer, 30)) === name);
    const start = headerStart + 30 + nameLength + header.getUint16(28, true);
    ensure(start + compressedSize <= offset && (!isDirectory || uncompressedSize === 0));
    expanded += uncompressedSize;
    ensure(expanded <= maxExpanded);
    ranges.push({ start: headerStart, end: start + compressedSize });
    if (!isDirectory) entries.set(name, { start, compressedSize, size: uncompressedSize, method, checksum });
    cursor += recordSize;
  }
  ensure(cursor === size);
  ranges.sort((a, b) => a.start - b.start);
  for (let index = 1; index < ranges.length; index++) ensure(ranges[index - 1].end <= ranges[index].start);
  return { blob, entries };
}

export async function readZipEntry(
  archive: Archive, path: string, type = '', verify = false
): Promise<Blob> {
  const entry = archive.entries.get(path);
  if (!entry) throw new Error('فایل موردنیاز در بسته نیست.');
  const slice = archive.blob.slice(entry.start, entry.start + entry.compressedSize, type);
  if (entry.method === 0 && !verify) return slice;
  const input = entry.method === 0 ? slice.stream() :
    slice.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  let size = 0;
  let crc = 0xffffffff;
  const checked = input.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.length;
      ensure(size <= entry.size);
      if (verify) {
        for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
      }
      controller.enqueue(chunk);
    },
    flush() {
      ensure(size === entry.size && (!verify || ((crc ^ 0xffffffff) >>> 0) === entry.checksum));
    },
  }));
  const extracted = await new Response(checked).blob();
  return type ? extracted.slice(0, extracted.size, type) : extracted;
}

const imageTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
};

export function imageType(path: string): string | undefined {
  const extension = path.split('.').at(-1)?.toLowerCase() ?? '';
  return Object.hasOwn(imageTypes, extension) ? imageTypes[extension] : undefined;
}
