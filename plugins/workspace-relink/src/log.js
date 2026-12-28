/**
 * Pure helpers for relinking JSONL session logs to a new project directory.
 * They mirror the shipped `dsh-session-persistence-jsonl` layout: one
 * `--<projectKey(cwd)>--/<encoded-id>/session.vN.jsonl[.zstd]` file per
 * Session, whose header line carries `cwd`, and whose
 * `working-directory/change` and `workspace-root/change` events carry the
 * effective directory.
 * @module dsh-plugin-workspace-relink/log
 */

import { promisify } from 'node:util';
import { constants, zstdCompress, zstdDecompress } from 'node:zlib';

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

const ZSTD_MAGIC = 0xFD2FB528;
const CHECKSUM = { params: { [constants.ZSTD_c_checksumFlag]: 1 } };
/** DSH 0.3 records directory moves as `workspace-root/change`. */
const CWD_EVENTS = ['working-directory/change', 'workspace-root/change'];

/**
 * The backend's readable project directory name for a cwd.
 * @param {string} cwd - absolute project directory.
 * @returns {string} the `--…--` directory name under the sessions root.
 */
export function projectKey(cwd) {
  if (cwd.length === 0) throw new Error('cannot encode an empty project path');
  let readable = '';
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-';
      separatorRun = true;
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0');
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`;
}

/**
 * Build a mapper that moves `from` and everything below it under `to`.
 * @param {string} from - old absolute directory.
 * @param {string} to - new absolute directory.
 * @returns {(path: string | undefined) => string | undefined} the relinked path, or undefined when `path` is outside `from`.
 */
export function pathMapper(from, to) {
  const base = from.replace(/[/\\]+$/, '') || from;
  return (path) => {
    if (typeof path !== 'string') return undefined;
    if (path === base || path === `${base}/`) return to;
    for (const sep of ['/', '\\']) {
      if (path.startsWith(base + sep)) return to.replace(/[/\\]+$/, '') + path.slice(base.length);
    }
    return undefined;
  };
}

/**
 * Relink one JSONL record. Only the header `cwd` and the directory
 * events change; every other line is returned untouched.
 * @param {string} line - one record without its newline.
 * @param {boolean} first - whether this is the log's header line.
 * @param {(path: string | undefined) => string | undefined} map - path mapper.
 * @returns {string} the original or rewritten line.
 */
export function relinkLine(line, first, map) {
  if (!first && !CWD_EVENTS.some(type => line.includes(type))) return line;
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return line;
  }
  if (first && record?.type === 'session') {
    const cwd = map(record.cwd);
    return cwd === undefined ? line : JSON.stringify({ ...record, cwd });
  }
  if (CWD_EVENTS.includes(record?.type) && record.data !== null && typeof record.data === 'object') {
    const cwd = map(record.data.cwd);
    return cwd === undefined ? line : JSON.stringify({ ...record, data: { ...record.data, cwd } });
  }
  return line;
}

/**
 * Locate complete Zstandard frames without decompressing them.
 * @param {Buffer} buffer - concatenated frames.
 * @returns {{ frames: { start: number, end: number }[], tornStart?: number }} complete frames, plus the start of an incomplete tail.
 */
export function scanZstdFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 5) return { frames, tornStart: start };
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error(`invalid Zstandard frame magic at byte ${offset}`);
    offset += 4;
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    if ((descriptor & 0x18) !== 0) throw new Error(`reserved Zstandard frame-header bit at byte ${offset - 1}`);
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 0x20) !== 0;
    const checksum = (descriptor & 0x04) !== 0;
    const dictionaryFlag = descriptor & 0x03;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    const headerBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buffer.length - offset < headerBytes) return { frames, tornStart: start };
    offset += headerBytes;
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start };
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const blockType = (blockHeader >>> 1) & 0x03;
      if (blockType === 0x03) throw new Error(`reserved Zstandard block type at byte ${offset - 3}`);
      const payload = blockType === 0x01 ? 1 : blockHeader >>> 3;
      if (buffer.length - offset < payload) return { frames, tornStart: start };
      offset += payload;
      if ((blockHeader & 1) !== 0) break;
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start };
      offset += 4;
    }
    frames.push({ start, end: offset });
  }
  return { frames };
}

/**
 * Relink a whole Session log. Unchanged frames (or raw lines) keep their
 * exact bytes; a torn tail is preserved for the backend's own recovery.
 * @param {Buffer} buffer - the selected generation's bytes.
 * @param {'zstd' | 'none'} compression - physical encoding.
 * @param {(path: string | undefined) => string | undefined} map - path mapper.
 * @returns {Promise<{ bytes: Buffer, header: Record<string, unknown>, changed: number }>} rewritten bytes, the new header, and the number of rewritten records.
 */
export async function relinkLog(buffer, compression, map) {
  let changed = 0;
  let header;
  const relinkText = (text, firstChunk) => {
    const lines = text.split('\n');
    return lines.map((line, index) => {
      if (line === '') return line;
      const first = firstChunk && index === 0;
      const next = relinkLine(line, first, map);
      if (first) header = JSON.parse(next);
      if (next !== line) changed++;
      return next;
    }).join('\n');
  };

  if (compression === 'none') {
    const cut = buffer.lastIndexOf(0x0A) + 1;
    const body = relinkText(buffer.subarray(0, cut).toString('utf8'), true);
    return { bytes: Buffer.concat([Buffer.from(body, 'utf8'), buffer.subarray(cut)]), header, changed };
  }

  const { frames, tornStart } = scanZstdFrames(buffer);
  if (frames.length === 0) throw new Error('session log has no complete header frame');
  const parts = [];
  for (const [index, { start, end }] of frames.entries()) {
    const raw = buffer.subarray(start, end);
    const text = (await decompress(raw)).toString('utf8');
    const next = relinkText(text, index === 0);
    parts.push(next === text ? raw : await compress(Buffer.from(next, 'utf8'), CHECKSUM));
  }
  if (tornStart !== undefined) parts.push(buffer.subarray(tornStart));
  return { bytes: Buffer.concat(parts), header, changed };
}
