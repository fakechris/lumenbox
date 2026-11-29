/**
 * The zip a directory template travels in (docs/proposal-directory-templates.md): a file map in, a file map out, and nothing
 * written to disk on the way. Hand-rolled on `node:zlib` because the format we need is small —
 * stored or deflated entries, one disk, sizes in the central directory — and everything outside
 * it is refused by name rather than guessed at: zip64, encryption, split archives, compression
 * methods other than store and deflate, symbolic links and other special files, a name that is
 * absolute or climbs out with `..`, a name seen twice. The reader trusts the central directory
 * (so a data descriptor, flag bit 3, is fine), bounds the entry count and every declared size
 * before it inflates anything, inflates with an output cap of the declared size, and checks the
 * length and the CRC of what came out — so a bomb is refused at its header, not after it went off.
 */

import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

export interface ZipLimits {
  /** Entries in the central directory, directories included. */
  maxEntries: number;
  /** Uncompressed bytes of any one file. */
  maxFileBytes: number;
  /** Uncompressed bytes of all files together. */
  maxTotalBytes: number;
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const END64_LOCATOR = 0x07064b50;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const UNIX_TYPE_MASK = 0o170000;
const UNIX_REGULAR = 0o100000;
const UNIX_DIRECTORY = 0o040000;

/**
 * Is this an entry name we may place under a root? Relative, forward slashes, no empty, `.`
 * or `..` segment, no drive letter, no control characters. The same rule guards the writer.
 */
export function safeRelativePath(name: string): boolean {
  if (name === "" || name.startsWith("/") || name.includes("\\") || /^[A-Za-z]:/.test(name)) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
  if (/[\u0000-\u001f\u007f]/.test(name)) return false;
  return name.split("/").every(segment => segment !== "" && segment !== "." && segment !== "..");
}

/** Reads a zip into `relative path → bytes`. Directory entries are dropped; every refusal names its entry. */
export function readZip(buffer: Buffer, limits: ZipLimits): { files: Map<string, Buffer> } | { problem: string } {
  const endAt = findEnd(buffer);
  if (endAt < 0) return { problem: "Not a zip: no end-of-central-directory record." };
  if (endAt >= 20 && buffer.readUInt32LE(endAt - 20) === END64_LOCATOR) return { problem: "Zip64 archives are not read; a template is far smaller than 4 GB." };
  const disk = buffer.readUInt16LE(endAt + 4);
  const centralDisk = buffer.readUInt16LE(endAt + 6);
  const entriesHere = buffer.readUInt16LE(endAt + 8);
  const entries = buffer.readUInt16LE(endAt + 10);
  const centralSize = buffer.readUInt32LE(endAt + 12);
  const centralOffset = buffer.readUInt32LE(endAt + 16);
  if (entries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) return { problem: "Zip64 archives are not read." };
  if (disk !== 0 || centralDisk !== 0 || entriesHere !== entries) return { problem: "Split (multi-disk) zips are not read." };
  if (entries > limits.maxEntries) return { problem: `The zip has ${entries} entries; a template has at most ${limits.maxEntries}.` };
  if (centralOffset + centralSize > endAt) return { problem: "The zip's central directory runs past its end record." };

  const files = new Map<string, Buffer>();
  let total = 0;
  let at = centralOffset;
  for (let index = 0; index < entries; index += 1) {
    if (at + 46 > endAt || buffer.readUInt32LE(at) !== CENTRAL) return { problem: `Zip entry ${index}: the central directory is damaged.` };
    const madeBy = buffer.readUInt16LE(at + 4) >> 8;
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const crc = buffer.readUInt32LE(at + 16);
    const compressedSize = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const startDisk = buffer.readUInt16LE(at + 34);
    const external = buffer.readUInt32LE(at + 38);
    const localAt = buffer.readUInt32LE(at + 42);
    if (at + 46 + nameLength > endAt) return { problem: `Zip entry ${index}: its name runs past the central directory.` };
    let name: string;
    try {
      name = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(at + 46, at + 46 + nameLength));
    } catch {
      return { problem: `Zip entry ${index}: its name is not UTF-8.` };
    }
    at += 46 + nameLength + extraLength + commentLength;

    const isDirectory = name.endsWith("/");
    const path = isDirectory ? name.slice(0, -1) : name;
    if (!safeRelativePath(path)) return { problem: `Zip entry "${name}": the name is absolute or leaves the template's folder.` };
    if ((flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) !== 0) return { problem: `Zip entry "${name}" is encrypted; templates travel unencrypted.` };
    if (compressedSize === 0xffffffff || size === 0xffffffff || localAt === 0xffffffff || startDisk === 0xffff) return { problem: `Zip entry "${name}" uses zip64.` };
    const unixType = madeBy === 3 ? (external >>> 16) & UNIX_TYPE_MASK : 0;
    if (unixType !== 0 && unixType !== UNIX_REGULAR && unixType !== UNIX_DIRECTORY) {
      return { problem: `Zip entry "${name}" is a symbolic link or another special file; a template holds only files and folders.` };
    }
    if (isDirectory || unixType === UNIX_DIRECTORY) continue;
    if (files.has(path)) return { problem: `Zip entry "${name}" appears twice.` };
    if (method !== 0 && method !== 8) return { problem: `Zip entry "${name}" uses compression method ${method}; only store and deflate are read.` };
    if (size > limits.maxFileBytes) return { problem: `Zip entry "${name}": ${size} bytes is more than a template file may be (${limits.maxFileBytes}).` };
    total += size;
    if (total > limits.maxTotalBytes) return { problem: `The zip unpacks to more than ${limits.maxTotalBytes} bytes; a template is at most that.` };

    if (localAt + 30 > centralOffset || buffer.readUInt32LE(localAt) !== LOCAL) return { problem: `Zip entry "${name}": its local header is missing.` };
    if ((buffer.readUInt16LE(localAt + 6) & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) !== 0) return { problem: `Zip entry "${name}" is encrypted.` };
    const dataAt = localAt + 30 + buffer.readUInt16LE(localAt + 26) + buffer.readUInt16LE(localAt + 28);
    if (dataAt + compressedSize > centralOffset) return { problem: `Zip entry "${name}": its data runs past the archive.` };
    const raw = buffer.subarray(dataAt, dataAt + compressedSize);
    let content: Buffer;
    if (method === 0) {
      content = Buffer.from(raw);
    } else {
      try {
        content = inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
      } catch (error) {
        return { problem: `Zip entry "${name}" could not be unpacked within its declared ${size} bytes (${error instanceof Error ? error.message : String(error)}).` };
      }
    }
    if (content.length !== size) return { problem: `Zip entry "${name}" holds ${content.length} bytes, not the ${size} it declares.` };
    if (crc32(content) !== crc) return { problem: `Zip entry "${name}" fails its CRC check; the archive is damaged.` };
    files.set(path, content);
  }
  return { files };
}

/** The end-of-central-directory record: within the last 22 + 65,535 bytes (the longest comment). */
function findEnd(buffer: Buffer): number {
  for (let at = buffer.length - 22; at >= 0 && at >= buffer.length - 22 - 0xffff; at -= 1) {
    if (buffer.readUInt32LE(at) === END && at + 22 + buffer.readUInt16LE(at + 20) === buffer.length) return at;
  }
  return -1;
}

/** Writes `relative path → bytes` as a deflated zip, every name under `prefix/`. */
export function writeZip(files: ReadonlyMap<string, Buffer>, prefix: string): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [path, data] of files) {
    const name = Buffer.from(`${prefix}/${path}`, "utf8");
    const compressed = deflateRawSync(data, { level: 6 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // names are UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, so the mode below is read
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((UNIX_REGULAR | 0o644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
