import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replaceLog } from '../src/index.js';

test('a rewritten log that DSH cannot read is replaced by the original', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'undo-'));
  const file = join(dir, 'session.v4.jsonl.zstd');
  await writeFile(file, 'original');

  await assert.rejects(replaceLog(file, Buffer.from('broken'), async () => {
    assert.equal(await readFile(file, 'utf8'), 'broken');
    throw new Error('unreadable');
  }), /unreadable/);
  assert.equal(await readFile(file, 'utf8'), 'original');

  await replaceLog(file, Buffer.from('shorter'), async () => {});
  assert.equal(await readFile(file, 'utf8'), 'shorter');
  assert.deepEqual(await readdir(dir), ['session.v4.jsonl.zstd']);
});
