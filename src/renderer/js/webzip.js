/**
 * A ZIP writer for the web backend.
 *
 * The desktop build shells out to `zip`, which obviously isn't available in a
 * browser, so Compress has to be written out here. It is a real deflate archive
 * — `CompressionStream('deflate-raw')` does the compression — not a stored-only
 * container, so the file that lands on disk is the same thing `zip` would have
 * produced and any unarchiver opens it.
 *
 * Everything is buffered in memory, one entry at a time, which is fine for the
 * sizes Explorer's Compress command is used on and is guarded below anyway.
 */

/** Refuse anything that would need Zip64, rather than writing a broken file. */
const MAX_ENTRY = 0xFFFFFFFF;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/** MS-DOS packed date/time, which is what a ZIP central directory stores. */
function dosDateTime(ms) {
  const d = new Date(ms || Date.now());
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream !== 'function' || bytes.length === 0) return null;
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  // A tiny or already-compressed file can deflate larger than it started.
  return out.length < bytes.length ? out : null;
}

/** Little-endian record builder; ZIP is little-endian throughout. */
function record(size) {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  let at = 0;
  return {
    bytes,
    u16(value) { view.setUint16(at, value, true); at += 2; return this; },
    u32(value) { view.setUint32(at, value >>> 0, true); at += 4; return this; },
    raw(chunk) { bytes.set(chunk, at); at += chunk.length; return this; },
  };
}

/**
 * Build a ZIP archive.
 *
 * @param {Array<{name: string, bytes: Uint8Array, mtime?: number}>} files
 *        `name` is the path inside the archive, using forward slashes. A name
 *        ending in `/` is written as a directory entry.
 * @param {(done: number, total: number, name: string) => void} [onProgress]
 * @returns {Promise<Blob>}
 */
export async function createZip(files, onProgress) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  let done = 0;
  const total = files.reduce((sum, f) => sum + (f.bytes?.length || 0), 0);

  for (const file of files) {
    const name = encoder.encode(file.name);
    const isDir = file.name.endsWith('/');
    const raw = isDir ? new Uint8Array(0) : file.bytes;

    if (raw.length > MAX_ENTRY) {
      throw new Error(`${file.name} is too large for a ZIP archive.`);
    }

    const packed = isDir ? null : await deflateRaw(raw);
    const body = packed || raw;
    const method = packed ? 8 : 0;
    const { time, date } = dosDateTime(file.mtime);
    const crc = crc32(raw);
    // Bit 11 says the name is UTF-8, which is how a file called "résumé.txt"
    // survives the trip into and back out of the archive.
    const flags = 0x0800;

    const local = record(30 + name.length);
    local.u32(0x04034b50).u16(20).u16(flags).u16(method).u16(time).u16(date)
      .u32(crc).u32(body.length).u32(raw.length).u16(name.length).u16(0).raw(name);
    chunks.push(local.bytes, body);

    const entry = record(46 + name.length);
    entry.u32(0x02014b50).u16(20).u16(20).u16(flags).u16(method).u16(time).u16(date)
      .u32(crc).u32(body.length).u32(raw.length).u16(name.length).u16(0).u16(0)
      .u16(0).u16(0).u32(isDir ? 0x10 : 0).u32(offset).raw(name);
    central.push(entry.bytes);

    offset += local.bytes.length + body.length;
    done += raw.length;
    onProgress?.(done, total, file.name);
  }

  const directorySize = central.reduce((sum, c) => sum + c.length, 0);
  const end = record(22);
  end.u32(0x06054b50).u16(0).u16(0).u16(central.length).u16(central.length)
    .u32(directorySize).u32(offset).u16(0);

  return new Blob([...chunks, ...central, end.bytes], { type: 'application/zip' });
}
