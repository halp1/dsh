import { test } from 'node:test';
import assert from 'node:assert/strict';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { planRewind, truncateLog } from '../src/log.js';

const input = id => ({ id, source: { kind: 'user' }, content: [] });
const splice = (removedCount, ...inserted) => ['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount, inserted }];
const reply = (turn, id) => ['assistant/message', { turn, step: 1, message: { id } }];
const log = rows => rows.map(([type, data], seq) => ({ type, seq, time: 1, data }));

const EVENTS = log([
  ['permission/preset', { preset: 'full-access' }], // 0
  ['turn/start', { turn: 1 }],
  reply(1, 'a1'),
  splice(0, input('queued')), // 3: still pending when turn 1 ends
  ['turn/end', { turn: 1 }], // 4
  ['session/title', { title: 'From turn 1', messageSeqs: [2], source: { kind: 'provider' } }], // 5
  splice(1),
  ['turn/start', { turn: 2 }],
  reply(2, 'a2'),
  ['turn/end', { turn: 2 }], // 9
  ['permission/preset', { preset: 'read-only' }],
  ['session/title', { title: 'From turn 2', messageSeqs: [8], source: { kind: 'provider' } }],
  ['turn/start', { turn: 3 }],
  reply(3, 'a3'),
  ['turn/end', { turn: 3 }], // 14
]);

const summary = ({ lastSeq, turns, additions }) => ({ lastSeq, turns, additions: additions.map(({ seq, type, data }) => [seq, type, data]) });

test('a rewind keeps settings and valid titles, and cancels input that was queued at the cut', () => {
  assert.deepEqual(summary(planRewind({ isSeeded: false }, 0, EVENTS, 'a1')), {
    lastSeq: 4,
    turns: 2,
    additions: [
      [5, 'session/end-seed', {}],
      [6, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' }],
      [7, 'session/title', { title: 'From turn 1', messageSeqs: [2], source: { kind: 'provider' } }],
      [8, 'permission/preset', { preset: 'read-only' }],
    ],
  });
  assert.deepEqual(summary(planRewind({ isSeeded: false }, 0, EVENTS, 'a2')).additions, [
    [10, 'session/end-seed', {}],
    [11, 'permission/preset', { preset: 'read-only' }],
    [12, 'session/title', { title: 'From turn 2', messageSeqs: [8], source: { kind: 'provider' } }],
  ]);
});

test('a fork stays a fork when the cut falls before its inherited marker', () => {
  const marker = inherited => planRewind({ isSeeded: true }, inherited, EVENTS, 'a2').additions[0].data;
  assert.deepEqual(marker(12), { inherited: true });
  assert.deepEqual(marker(6), {});
});

test('refuses a missing response, an open turn, and the last response', () => {
  const code = (events, id) => {
    try {
      return planRewind({ isSeeded: false }, 0, events, id);
    } catch (error) {
      return error.code;
    }
  };
  assert.equal(code(EVENTS, 'gone'), 'unknown-message');
  assert.equal(code(EVENTS.slice(0, 14), 'a3'), 'turn-open');
  assert.equal(code(EVENTS, 'a3'), 'nothing-after');
});

const HEADER = `${JSON.stringify({ type: 'session', version: 4, id: 's' })}\n`;
const text = events => events.map(event => `${JSON.stringify(event)}\n`).join('');
const frame = value => zstdCompressSync(Buffer.from(value), { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
const expected = plan => HEADER + text([...EVENTS.slice(0, plan.lastSeq + 1), ...plan.additions]);

for (const split of [[5], [3, 11], [1, 2, 3, 4, 5, 6]]) {
  test(`cuts compressed logs whose frames end after rows ${split}, keeping earlier frames byte for byte`, async () => {
    const edges = [0, ...split, EVENTS.length];
    const frames = [frame(HEADER), ...edges.slice(1).map((end, index) => frame(text(EVENTS.slice(edges[index], end))))];
    const plan = planRewind({ isSeeded: false }, 0, EVENTS, 'a1');
    const torn = frame('lost').subarray(0, 7);
    const result = await truncateLog(Buffer.concat([...frames, torn]), true, plan);

    let offset = 0;
    let decoded = '';
    let count = 0;
    while (offset < result.length) {
      const { buffer, engine } = zstdDecompressSync(result.subarray(offset), { info: true });
      decoded += buffer.toString();
      offset += engine.bytesWritten;
      count += 1;
    }
    assert.equal(decoded, expected(plan));
    const untouched = Buffer.concat(frames.slice(0, count - 1));
    assert.ok(result.subarray(0, untouched.length).equals(untouched));
  });
}

test('cuts plain JSONL logs', async () => {
  const plan = planRewind({ isSeeded: false }, 0, EVENTS, 'a2');
  assert.equal((await truncateLog(Buffer.from(HEADER + text(EVENTS)), false, plan)).toString(), expected(plan));
});
