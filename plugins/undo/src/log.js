/**
 * Pure planning and byte surgery for rewinding one JSONL Session log. The
 * shipped store keeps one header row followed by one row per event, so the
 * event with seq N is row N + 1. Compressed logs are concatenated Zstandard
 * frames, the first holding only the header.
 * @module dsh-plugin-undo/log
 */
import { promisify } from 'node:util';
import { constants, zstdCompress, zstdDecompress } from 'node:zlib';

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);
const CHECKSUM = { params: { [constants.ZSTD_c_checksumFlag]: 1 } };

/** Session settings, not conversation: the latest value survives a rewind, so tightened permissions never loosen. */
const CARRIED = new Set(['permission/preset', 'sandbox/mode', 'approval/policy', 'model/selection']);

/** A refusal the browser shows as-is. */
export class UndoError extends Error {
  /**
   * @param {string} code - stable machine-readable reason.
   * @param {string} message - human-readable explanation.
   * @param {number} status - HTTP status.
   */
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** A title stays valid while every message it was derived from is kept. */
function isCarried(event, lastSeq) {
  if (event.type === 'session/title') return event.data.messageSeqs.every(seq => seq <= lastSeq);
  return CARRIED.has(event.type);
}

/** Cancel input that was still queued at the cut, which would otherwise be sent again. */
function inboxClears(kept) {
  const pending = { 'next-step': 0, 'next-turn': 0 };
  for (const { type, data } of kept) {
    if (type === 'agent/inbox/spliced') pending[data.target] += data.inserted.length - (data.removedCount ?? 0);
  }
  return Object.entries(pending).filter(([, count]) => count > 0).map(([target, removedCount]) => ({
    type: 'agent/inbox/spliced',
    data: { target, start: 0, removedCount, inserted: [], outcome: 'canceled' },
  }));
}

/**
 * Plan a rewind to the end of the turn that produced one assistant message.
 * @param {{ isSeeded: boolean }} header - Session header.
 * @param {number} inheritedEventCount - seq of a fork's inherited marker.
 * @param {readonly object[]} events - the complete log from seq 0.
 * @param {string} messageId - assistant message to rewind to.
 * @returns {{ lastSeq: number, turns: number, additions: object[] }} the last
 *   kept seq, the number of deleted turns, and the events to append after the cut.
 */
export function planRewind(header, inheritedEventCount, events, messageId) {
  const at = events.findLastIndex(({ type, data }) => type === 'assistant/message' && data.message.id === messageId);
  if (at < 0) throw new UndoError('unknown-message', 'that response is no longer in the conversation', 404);
  const { turn } = events[at].data;
  const end = events.findIndex(({ type, data }, index) => index > at && type === 'turn/end' && data.turn === turn);
  if (end < 0) throw new UndoError('turn-open', 'that response has not finished yet');

  const removed = events.slice(end + 1);
  const turns = removed.filter(({ type }) => type === 'turn/start').length;
  if (turns === 0) throw new UndoError('nothing-after', 'there is nothing after that response');

  const latest = new Map();
  for (const event of removed) {
    if (!isCarried(event, end)) continue;
    latest.delete(event.type);
    latest.set(event.type, event);
  }
  // A fork must keep an inherited marker. Cutting before it makes the whole kept prefix inherited.
  const marker = { type: 'session/end-seed', data: header.isSeeded && inheritedEventCount > end ? { inherited: true } : {} };
  const time = Date.now();
  const additions = [marker, ...inboxClears(events.slice(0, end + 1)), ...latest.values()]
    .map(({ type, data }, index) => ({ type, seq: end + 1 + index, time, data }));
  return { lastSeq: end, turns, additions };
}

/** Offset just past the first `count` lines. */
function lineOffset(text, count) {
  let offset = 0;
  for (let line = 0; line < count; line++) offset = text.indexOf('\n', offset) + 1;
  return offset;
}

function cutText(text, rows, lastSeq, additions) {
  const kept = text.slice(0, lineOffset(text, rows));
  const last = JSON.parse(kept.slice(kept.lastIndexOf('\n', kept.length - 2) + 1));
  if (last.seq !== lastSeq || last.type !== 'turn/end') throw new Error(`session log row for seq ${lastSeq} is not the planned turn end`);
  return Buffer.from(kept + additions.map(event => `${JSON.stringify(event)}\n`).join(''), 'utf8');
}

/**
 * Cut a log after `lastSeq` and append `additions`. Frames before the cut keep their exact bytes.
 * @param {Buffer} bytes - the stored log.
 * @param {boolean} compressed - whether the log is Zstandard frames rather than plain JSONL.
 * @param {{ lastSeq: number, additions: object[] }} plan - see {@link planRewind}.
 * @returns {Promise<Buffer>} the new log.
 */
export async function truncateLog(bytes, compressed, { lastSeq, additions }) {
  const wanted = lastSeq + 2;
  if (!compressed) return cutText(bytes.toString('utf8'), wanted, lastSeq, additions);
  let rows = 0;
  let offset = 0;
  while (offset < bytes.length) {
    // Node decodes one frame per call and reports how much input that frame used.
    const { buffer, engine } = await decompress(bytes.subarray(offset), { info: true });
    const text = buffer.toString('utf8');
    const lines = text.split('\n').length - 1;
    if (engine.bytesWritten === 0 || (offset === 0 && lines !== 1)) throw new Error('unexpected session log framing');
    if (rows + lines >= wanted) {
      const cut = await compress(cutText(text, wanted - rows, lastSeq, additions), CHECKSUM);
      return Buffer.concat([bytes.subarray(0, offset), cut]);
    }
    rows += lines;
    offset += engine.bytesWritten;
  }
  throw new Error(`session log ends before seq ${lastSeq}`);
}
