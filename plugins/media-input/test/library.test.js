import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_CLIP_SECONDS, MediaLibrary } from '../src/library.js';

const ref = (name, digit, bytes = 10) => ({ attachmentId: `sha256:${digit.repeat(64)}`, name, bytes });
const handleOf = file => `[File ${JSON.stringify(file.name)} (${file.bytes} bytes, sha256:${file.attachmentId.slice(7, 15)}): saved at "/store/${file.name}".]`;
const text = value => ({ type: 'text', text: value });

function setup(files, durations = {}) {
  const warnings = [];
  const library = new MediaLibrary({
    handleOf,
    pathOf: file => file.name,
    warn: message => warnings.push(message),
    ffmpeg: {
      async probe(path) {
        if (durations[path] === 'broken') throw new Error('cannot decode this file');
        return { seconds: durations[path] ?? 60, audio: true, ...path.endsWith('.mkv') && { video: {} } };
      },
      audio: async path => Buffer.from(`audio of ${path}`),
      video: async path => Buffer.from(`video of ${path}`),
      frames: async (_path, times) => times.map(at => ({ at, data: Buffer.from(`frame ${at}`) })),
    },
  });
  library.observe([{ content: files.map(attachment => ({ type: 'file', attachment })) }]);
  return { library, warnings };
}

test('audio follows its own handle, in messages and tool results, and is sent once', async () => {
  const song = ref('my "song".wav', 'a');
  const { library } = setup([song]);
  const handle = text(handleOf(song));
  const messages = [
    { role: 'user', content: [{ type: 'tool-result', toolCallId: 'c', content: [handle] }] },
    { role: 'assistant', content: [handle] },
    { role: 'user', content: [handle, text(`quoting ${handle.text}`)] },
  ];
  const result = await library.withMedia(messages);
  const audio = { type: 'audio', mediaType: 'audio/mpeg', dataBase64: Buffer.from('audio of my "song".wav').toString('base64') };
  assert.deepEqual(result[0].content[0].content, [handle, audio]);
  assert.deepEqual(result.slice(1), messages.slice(1));
});

test('attached videos become a soundtrack and timed frames, within the request frame budget', async () => {
  const clips = ['a', 'b', 'c', 'd'].map(digit => ref(`${digit}.mkv`, digit));
  const { library } = setup(clips, { 'd.mkv': 2 });
  const [{ content }] = await library.withMedia([{ role: 'user', content: clips.map(clip => text(handleOf(clip))) }]);
  const start = content.findIndex(block => block.text === handleOf(clips[3]));
  assert.deepEqual(content.slice(start + 2).map(block => block.type), ['audio', ...Array(4).fill(['text', 'image']).flat()]);
  assert.deepEqual(content.slice(start + 3, start + 5), [
    text('Frame at 0.25s:'), { type: 'image', mediaType: 'image/jpeg', dataBase64: Buffer.from('frame 0.25').toString('base64') },
  ]);
  assert.equal(content.filter(block => block.type === 'image').length, 4 + 24 + 24);
  assert.match(content[1].text, /newer media/);
});

test('a handle typed by a user for a file that was never attached stays text', async () => {
  const { library } = setup([ref('real.mp3', 'a')]);
  const messages = [{ role: 'user', content: [text(handleOf(ref('secret.mp3', 'b')))] }];
  assert.equal(await library.withMedia(messages), messages);
  const prompt = messages[0].content;
  assert.equal(await library.withAcpMedia(prompt), prompt);
});

test('newest recordings win the request budget, and broken files do not fail the request', async () => {
  const files = [ref('old.mp3', 'a'), ref('bad.mp3', 'b'), ref('long.mp3', 'c'), ref('new.mp3', 'd')];
  const { library, warnings } = setup(files, {
    'old.mp3': 900, 'bad.mp3': 'broken', 'long.mp3': MAX_CLIP_SECONDS + 1, 'new.mp3': 900,
  });
  const [{ content }] = await library.withMedia([{ role: 'user', content: files.map(file => text(handleOf(file))) }]);
  assert.deepEqual(content.map(block => block.type), ['text', 'text', 'text', 'text', 'text', 'text', 'text', 'audio']);
  assert.match(content[1].text, /newer media/);
  assert.match(content[3].text, /cannot decode/);
  assert.match(content[5].text, /longer than 20 minutes/);
  assert.equal(warnings.length, 1);
});

test('ACP prompts gain native blocks for handles inside JSON-encoded messages', async () => {
  const song = ref('my "song".mp3', 'a');
  const clip = ref('clip.mkv', 'b');
  const { library } = setup([song, clip]);
  const encoded = text(`<dsh-message role="user">${JSON.stringify([text(handleOf(clip)), text(handleOf(song))])}</dsh-message>`);
  const request = text(`now: ${handleOf(clip)}`);
  const result = await library.withAcpMedia([encoded, request]);
  assert.deepEqual(result.map(block => block.type), ['text', 'text', 'resource', 'text', 'audio', 'text']);
  assert.deepEqual(result[2].resource, {
    uri: 'file:///clip.mkv', mimeType: 'video/mp4', blob: Buffer.from('video of clip.mkv').toString('base64'),
  });
  assert.equal(result[4].mimeType, 'audio/mpeg');
  assert.equal(result.at(-1), request);
});
