import { test } from 'node:test';
import assert from 'node:assert/strict';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { pathMapper, projectKey, relinkLog, scanZstdFrames } from '../src/log.js';

const frame = text => zstdCompressSync(Buffer.from(text), { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
const lines = (...records) => `${records.map(record => JSON.stringify(record)).join('\n')}\n`;
const header = cwd => ({ type: 'session', version: 4, id: 's1', createdAt: 1, cwd, isSeeded: false, delegationDepth: 0 });
const cd = (seq, cwd) => ({ type: 'working-directory/change', seq, time: seq, data: { cwd } });
const message = (seq, text) => ({ type: 'user/message', seq, time: seq, data: { text } });

test('path mapping only moves the folder itself and its descendants', () => {
  const map = pathMapper('/Users/me/code/old', '/Users/me/code/new');
  assert.equal(map('/Users/me/code/old'), '/Users/me/code/new');
  assert.equal(map('/Users/me/code/old/'), '/Users/me/code/new');
  assert.equal(map('/Users/me/code/old/pkg/a'), '/Users/me/code/new/pkg/a');
  assert.equal(map('/Users/me/code/older'), undefined);
  assert.equal(map('/Users/me/code'), undefined);
  assert.equal(map(undefined), undefined);
});

test('project key matches the JSONL backend layout', () => {
  assert.equal(projectKey('/Users/halp/code/dsh'), '--Users-halp-code-dsh--');
  assert.equal(projectKey('/Users/halp/code/haelp.dev'), '--Users-halp-code-haelp.dev--');
  assert.equal(projectKey('/a b/~x'), '--a~0020b-~007Ex--');
  assert.equal(projectKey('/'), '--root--');
});

test('zstd log: rewrites header and cd frames, keeps other frames byte-identical and the torn tail intact', async () => {
  const untouched = frame(lines(message(2, '/Users/me/old is mentioned in chat')));
  const torn = frame(lines(message(5, 'tail'))).subarray(0, 9);
  const source = Buffer.concat([
    frame(lines(header('/Users/me/old'))),
    frame(lines(message(1, 'hi'), cd(1, '/Users/me/old/sub'))),
    untouched,
    frame(lines(cd(3, '/elsewhere'))),
    torn,
  ]);
  const { bytes, header: next, changed } = await relinkLog(source, 'zstd', pathMapper('/Users/me/old', '/Users/me/new'));

  assert.equal(next.cwd, '/Users/me/new');
  assert.equal(changed, 2);
  const { frames, tornStart } = scanZstdFrames(bytes);
  assert.equal(frames.length, 4);
  assert.deepEqual(bytes.subarray(tornStart), torn);
  assert.deepEqual(bytes.subarray(frames[2].start, frames[2].end), untouched);
  const decoded = frames.map(({ start, end }) => zstdDecompressSync(bytes.subarray(start, end)).toString())
    .join('').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(decoded.map(record => record.cwd ?? record.data?.cwd ?? record.data?.text), [
    '/Users/me/new', 'hi', '/Users/me/new/sub', '/Users/me/old is mentioned in chat', '/elsewhere',
  ]);
});

test('raw log: rewrites complete lines and preserves an incomplete final line', async () => {
  const source = Buffer.from(`${lines(header('/w/old'), cd(1, '/w/old'))}{"type":"user/mes`);
  const { bytes, changed } = await relinkLog(source, 'none', pathMapper('/w/old', '/w/new'));
  assert.equal(changed, 2);
  assert.equal(bytes.toString(), `${lines(header('/w/new'), cd(1, '/w/new'))}{"type":"user/mes`);
});
