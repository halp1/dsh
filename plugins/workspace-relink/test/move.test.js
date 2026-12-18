import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { layoutMoves, moveSession } from '../src/index.js';
import { projectKey, scanZstdFrames } from '../src/log.js';

const frame = record => zstdCompressSync(Buffer.from(`${JSON.stringify(record)}\n`), { params: { [constants.ZSTD_c_checksumFlag]: 1 } });

async function seed(root, cwd, id) {
  const dir = join(root, projectKey(cwd), id);
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'session.v4.jsonl.zstd');
  await writeFile(file, Buffer.concat([
    frame({ type: 'session', version: 4, id, createdAt: 1, cwd, isSeeded: false, delegationDepth: 0 }),
    frame({ type: 'user/message', seq: 0, time: 1, data: { text: 'keep me' } }),
  ]));
  await writeFile(join(dir, 'session.lock'), '');
  return { header: { id, cwd }, location: { kind: 'jsonl', path: file } };
}

const decode = bytes => scanZstdFrames(bytes).frames.map(({ start, end }) => JSON.parse(zstdDecompressSync(bytes.subarray(start, end)).toString()));

test('moves the root session and a nested-cwd session under the new project directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'relink-'));
  const sessions = [
    await seed(root, '/code/old', 'session-a'),
    await seed(root, '/code/old/pkg', 'session-b'),
    await seed(root, '/code/other', 'session-c'),
  ];
  const moves = layoutMoves(sessions.slice(0, 2), '/code/old', '/code/new');
  for (const move of moves) await moveSession(move);

  assert.deepEqual((await readdir(root)).sort(), [projectKey('/code/new'), projectKey('/code/new/pkg'), projectKey('/code/other')].sort());
  const a = decode(await readFile(join(root, projectKey('/code/new'), 'session-a', 'session.v4.jsonl.zstd')));
  const b = decode(await readFile(join(root, projectKey('/code/new/pkg'), 'session-b', 'session.v4.jsonl.zstd')));
  assert.equal(a[0].cwd, '/code/new');
  assert.equal(b[0].cwd, '/code/new/pkg');
  assert.equal(a[1].data.text, 'keep me');
  assert.deepEqual((await readdir(join(root, projectKey('/code/new'), 'session-a'))).sort(), ['session.lock', 'session.v4.jsonl.zstd']);
});

test('refuses a log that is not under its own project directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'relink-'));
  const session = await seed(root, '/code/old', 'session-a');
  assert.throws(() => layoutMoves([{ ...session, header: { ...session.header, cwd: '/code/elsewhere' } }], '/code/old', '/code/new'), { code: 'unexpected-layout' });
});
