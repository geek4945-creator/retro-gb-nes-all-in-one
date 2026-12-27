// Nintendo 64 ROM preparation, done in memory right before the emulator starts (the stored library copy is never changed).
//
//  * Byte order: .z64 is big-endian (80 37 12 40), .v64 is byte-swapped (37 80 40 12), .n64 is little-endian (40 12 37 80).
//    Everything is converted to .z64 so the core always gets the format it handles best, whatever the file extension says.
//  * .zip: a zip holding exactly one N64 ROM is unpacked here, so the byte order inside the zip is normalised too.
//  * Headerless dumps (a copier header or padding in front of the real header) are trimmed to the header.
//
// Returns { data, file, format, notes, changed } — format describes what the file was ("z64", "v64", "n64", "zip/v64", …).

const MAGIC = { z64: 0x80371240, v64: 0x37804012, n64: 0x40123780 };

function order(u8, at = 0) {
  if (u8.length < at + 4) return null;
  const w = ((u8[at] << 24) | (u8[at + 1] << 16) | (u8[at + 2] << 8) | u8[at + 3]) >>> 0;
  return w === MAGIC.z64 ? 'z64' : w === MAGIC.v64 ? 'v64' : w === MAGIC.n64 ? 'n64' : null;
}
/** Finds the N64 header within the first 64 KB (headerless / copier-header dumps start a bit later). */
function findHeader(u8) {
  if (order(u8)) return 0;
  for (let at = 512; at <= 0x10000 && at + 4 <= u8.length; at += 512) if (order(u8, at)) return at;
  return -1;
}
function toZ64(u8, fmt) {
  const out = new Uint8Array(u8.length - (u8.length % (fmt === 'z64' ? 1 : fmt === 'v64' ? 2 : 4)));
  if (fmt === 'v64') { for (let i = 0; i < out.length; i += 2) { out[i] = u8[i + 1]; out[i + 1] = u8[i]; } }
  else if (fmt === 'n64') { for (let i = 0; i < out.length; i += 4) { out[i] = u8[i + 3]; out[i + 1] = u8[i + 2]; out[i + 2] = u8[i + 1]; out[i + 3] = u8[i]; } }
  else out.set(u8.subarray(0, out.length));
  return out;
}
const isZip = (u8) => u8.length > 4 && u8[0] === 0x50 && u8[1] === 0x4b && (u8[2] === 3 || u8[2] === 5 || u8[2] === 7);
const base = (name) => String(name || 'game').replace(/\.[^.]+$/, '');

/**
 * @param {ArrayBuffer|Uint8Array} input  ROM bytes as stored in the library
 * @param {string} file                   stored file name
 * @param {(blob: Blob) => Promise<{name: string, data: Uint8Array}[]>} [unzip]  detect.js unzipEntries
 */
export async function prepareN64(input, file, unzip) {
  let u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  const notes = [];
  let format = null, name = file;
  if (isZip(u8) && unzip) {
    try {
      const entries = (await unzip(new Blob([u8]))).filter((e) => e.data && e.data.length >= 0x1000 && !/^__MACOSX|\.txt$|\.nfo$/i.test(e.name));
      const roms = entries.filter((e) => findHeader(e.data) >= 0);
      if (roms.length === 1) { format = 'zip'; u8 = roms[0].data; name = roms[0].name || file; notes.push('unpacked from ' + file); }
      else if (roms.length > 1) notes.push('zip holds ' + roms.length + ' N64 ROMs; left packed');
    } catch (e) { notes.push('zip unpack failed: ' + (e && e.message)); }
  }
  const at = findHeader(u8);
  if (at < 0) return { data: u8, file, format: format ? format + '/unknown' : 'unknown', notes: [...notes, 'no N64 header found'], changed: u8 !== input && !(input instanceof Uint8Array && u8.buffer === input.buffer) };
  const fmt = order(u8, at);
  if (at > 0) { u8 = u8.subarray(at); notes.push('removed ' + at + ' bytes in front of the ROM header'); }
  const full = (format ? format + '/' : '') + fmt + (at > 0 ? '+header' : '');
  const changed = fmt !== 'z64' || at > 0 || format === 'zip';
  const data = fmt === 'z64' && at === 0 ? u8 : toZ64(u8, fmt);
  if (fmt !== 'z64') notes.push('converted ' + fmt + ' byte order to z64');
  return { data, file: changed ? base(name) + '.z64' : file, format: full, notes, changed };
}

/** Short description of an N64 ROM for crash reports. */
export function describeN64(input) {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
  if (isZip(u8)) return 'zip';
  const at = findHeader(u8);
  return at < 0 ? 'unknown' : order(u8, at) + (at ? '+header' : '');
}
