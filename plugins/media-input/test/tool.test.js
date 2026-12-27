import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Ffmpeg } from '../src/ffmpeg.js';
import { readMediaTool } from '../src/tool.js';

const skip = spawnSync('ffmpeg', ['-version']).status === 0 ? false : 'ffmpeg is not installed';
const directory = mkdtempSync(join(tmpdir(), 'media-input-test-'));
const video = join(directory, 'clip.mov');
const ffmpeg = new Ffmpeg();

before(() => {
  if (skip) return;
  const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=d=4:s=322x242:r=10',
    '-f', 'lavfi', '-i', 'sine=d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', video]);
  assert.equal(made.status, 0, made.stderr.toString());
});
after(() => rmSync(directory, { recursive: true, force: true }));

function run(args, { modalities, native = false, denied = false }) {
  const saved = [];
  const asked = [];
  const services = {
    llm: {
      resolveModelInfo: async () => ({ inputModalities: modalities }),
      async* stream(options) {
        asked.push(options);
        yield { type: 'block-end', block: { type: 'text', text: 'it beeps' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
    attachments: {
      saveFile: async file => (saved.push(file), { attachmentId: 'f', name: file.name, bytes: file.data.length }),
      saveImage: async image => (saved.push(image), { attachmentId: `i${saved.length}`, name: image.name }),
    },
  };
  const ctx = {
    get: name => services[name],
    fs: {
      resolve: async path => ({ displayPath: path }),
      stat: async target => (statSync(target.displayPath), { type: 'file' }),
      readByteRange: async () => { if (denied) throw new Error('denied by policy'); },
      processPath: target => target.displayPath,
    },
  };
  const tool = readMediaTool({ ctx, ffmpeg, isNative: () => native });
  const exec = { agent: { session: { requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) } } };
  return tool.execute(args, exec).then(value => ({ value, saved, asked, content: tool.output.render(args, value) }));
}

test('returned media follows what the model accepts', { skip }, async () => {
  const args = { file_path: video, start_seconds: 1, end_seconds: 3, frames: 2 };
  const both = await run(args, { modalities: ['text', 'image', 'audio'] });
  assert.deepEqual(both.content.map(block => block.type), ['text', 'text', 'image', 'text', 'image', 'text', 'file']);
  assert.deepEqual(both.value.frames.map(frame => frame.at), [1.5, 2.5]);
  assert.deepEqual([...both.saved[0].data.subarray(0, 2)], [0xff, 0xd8]);
  const track = join(directory, 'track.mp3');
  writeFileSync(track, both.saved[2].data);
  assert.ok(Math.abs((await ffmpeg.probe(track)).seconds - 2) < 0.2);

  const imagesOnly = await run(args, { modalities: ['text', 'image'] });
  assert.deepEqual(imagesOnly.content.map(block => block.type), ['text', 'text', 'image', 'text', 'image']);
  assert.equal(imagesOnly.content[1].text, 'Frame at 1.5s:');
  assert.match(imagesOnly.content[0].text, /cannot hear audio/);

  await assert.rejects(run(args, { modalities: ['text'] }), /cannot watch video/);
  await assert.rejects(run({ ...args, start_seconds: 9, end_seconds: 10 }, { modalities: ['text', 'image'] }), /past the end/);
});

test('fps and crop return exact moments and regions, and say where to continue', { skip }, async () => {
  const model = { modalities: ['text', 'image'] };
  const zoomed = await run({ file_path: video, start_seconds: 1, end_seconds: 1.4, fps: 10, crop: { x: 10, y: 10, width: 64, height: 32 } }, model);
  assert.deepEqual(zoomed.value.frames.map(frame => frame.at), [1, 1.1, 1.2, 1.3]);
  const image = join(directory, 'crop.jpg');
  writeFileSync(image, zoomed.saved[0].data);
  assert.equal(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', image]).stdout.toString().trim(), '64,32');

  const cut = await run({ file_path: video, fps: 60 }, model);
  assert.equal(cut.value.frames.length, 60);
  assert.match(cut.content[0].text, /start_seconds 1 for the rest/);
  await assert.rejects(run({ file_path: video, crop: { x: 300, y: 0, width: 64, height: 64 } }, model), /inside the 322x242/);
  await assert.rejects(run({ file_path: video, fps: 2, frames: 2 }, model), /not both/);
});

test('sideways recordings and sound that outlasts the picture still give frames', { skip }, async () => {
  const phone = join(directory, 'phone.mp4');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-display_rotation', '90', '-i', video, '-f', 'lavfi', '-i', 'sine=d=8',
    '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', phone]);
  assert.equal(made.status, 0, made.stderr.toString());
  assert.deepEqual((await ffmpeg.probe(phone)).video, { width: 242, height: 322 });
  const { value } = await run({ file_path: phone, frames: 4 }, { modalities: ['text', 'image'] });
  assert.deepEqual(value.frames.map(frame => frame.at), [1, 3]);

  const quiet = join(directory, 'quiet.mp4');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-i', video, '-f', 'lavfi', '-i', 'sine=d=1', '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', quiet]).status, 0);
  const late = await run({ file_path: quiet, start_seconds: 2.5, end_seconds: 3, frames: 1 }, { modalities: ['image', 'audio'] });
  assert.equal(late.value.audio, undefined);
  assert.match(late.content[0].text, /nothing in this range/);
});

test('providers that take media only in prompts answer from a clip', { skip }, async () => {
  const { asked, saved, content } = await run({ file_path: video, start_seconds: 2, question: 'What is it?' }, { native: true });
  const [{ messages: [message], purpose }] = asked;
  assert.equal(purpose, 'read-media');
  assert.equal(message.content[0].attachment.name, 'clip.mp4');
  assert.match(message.content[1].text, /^What is it\? This clip starts 2s/);
  const clip = join(directory, 'out.mp4');
  writeFileSync(clip, saved[0].data);
  const probed = await ffmpeg.probe(clip);
  assert.ok(probed.audio && Math.abs(probed.seconds - 2) < 0.3);
  assert.match(content[0].text, /it beeps/);
});

test('policy refusals and playlists never reach a decode', { skip }, async () => {
  await assert.rejects(run({ file_path: video }, { modalities: ['image'], denied: true }), /denied by policy/);
  const playlist = join(directory, 'list.mp4');
  writeFileSync(playlist, `ffconcat version 1.0\nfile '${video}'\n`);
  await assert.rejects(ffmpeg.probe(playlist), /cannot decode/);
});
