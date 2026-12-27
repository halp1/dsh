import { basename, extname } from 'node:path';
import { MediaError } from './ffmpeg.js';
import { MAX_CLIP_SECONDS, MAX_VIDEO_BYTES, frameTimes, kindOf } from './library.js';

const DEFAULT_FRAMES = 8;
const MAX_FRAMES = 60;
const MAX_FPS = 60;
const DEFAULT_QUESTION = 'Describe what happens with timestamps, and transcribe any speech.';

const round = value => Math.round(value * 1000) / 1000;

export function parseArgs(args) {
  const { file_path: path, question, start_seconds: start = 0, end_seconds: end, frames, fps, crop } = args ?? {};
  if (typeof path !== 'string' || path.trim() === '') throw new MediaError('file_path must be a non-empty string');
  if (question !== undefined && typeof question !== 'string') throw new MediaError('question must be a string');
  if (!Number.isFinite(start) || start < 0) throw new MediaError('start_seconds must be zero or more');
  if (end !== undefined && (!Number.isFinite(end) || end <= start)) throw new MediaError('end_seconds must be greater than start_seconds');
  if (frames !== undefined && (!Number.isInteger(frames) || frames < 1 || frames > MAX_FRAMES)) {
    throw new MediaError(`frames must be a whole number from 1 to ${MAX_FRAMES}`);
  }
  if (fps !== undefined && (!Number.isFinite(fps) || fps <= 0 || fps > MAX_FPS)) throw new MediaError(`fps must be above 0 and at most ${MAX_FPS}`);
  if (fps !== undefined && frames !== undefined) throw new MediaError('give either frames or fps, not both');
  return { path, question: question?.trim() || DEFAULT_QUESTION, start, end, frames, fps, crop };
}

export function checkCrop(crop, video) {
  if (crop === undefined) return undefined;
  if (!video) throw new MediaError('crop only applies to video');
  const { x, y, width, height } = crop;
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width < 16 || height < 16
    || x + width > video.width || y + height > video.height) {
    throw new MediaError(`crop must be whole pixels, at least 16x16, inside the ${video.width}x${video.height} picture`);
  }
  return { x, y, width, height };
}

/** Frame times for the request, and whether the frame limit cut the range short. */
export function planFrames({ frames, fps }, range) {
  if (fps === undefined) return { times: frameTimes(range, frames ?? DEFAULT_FRAMES) };
  const wanted = Math.max(1, Math.ceil(range.seconds * fps - 1e-6));
  const times = Array.from({ length: Math.min(wanted, MAX_FRAMES) }, (_, index) => round(range.start + index / fps));
  return { times, ...wanted > MAX_FRAMES && { next: round(range.start + MAX_FRAMES / fps) } };
}

export function clipRange({ start, end }, seconds) {
  if (start >= seconds) throw new MediaError(`start_seconds is past the end of this ${round(seconds)}s file`);
  const stop = Math.min(end ?? seconds, seconds);
  const length = Math.min(stop - start, MAX_CLIP_SECONDS);
  return { start, seconds: length, end: start + length, shortened: start + length < stop };
}

export function render(_args, value) {
  const lines = [
    `<path>${value.path}</path>`,
    `${value.kind}, ${value.duration}s long${value.size ? `, ${value.size}` : ''}. This result covers ${value.start}s to ${value.end}s.`,
    ...value.notes,
    ...value.answer === undefined ? [] : [value.answer],
  ];
  return [
    { type: 'text', text: lines.join('\n') },
    ...value.frames.flatMap(frame => [{ type: 'text', text: `Frame at ${frame.at}s:` }, { type: 'image', attachment: frame.image }]),
    ...value.audio ? [{ type: 'text', text: `Sound from ${value.start}s to ${value.end}s:` }, { type: 'file', attachment: value.audio }] : [],
  ];
}

async function ask(llm, route, ref, question, signal) {
  const answer = [];
  const stream = llm.stream({
    ...route,
    purpose: 'read-media',
    signal,
    messages: [{ role: 'user', content: [{ type: 'file', attachment: ref }, { type: 'text', text: question }] }],
  });
  for await (const chunk of stream) {
    if (chunk.type === 'block-end' && chunk.block.type === 'text') answer.push(chunk.block.text);
    if (chunk.type === 'finish' && chunk.reason.failure) throw new MediaError(chunk.reason.failure.message);
  }
  if (answer.length === 0) throw new MediaError('the model returned no answer about this file');
  return answer.join('\n');
}

/** @param isNative whether a provider takes media in prompts but not in tool results. */
export function readMediaTool({ ctx, ffmpeg, isNative }) {
  return {
    name: 'read_media',
    description: 'Listen to an audio file or watch a video file. Video comes back as frames, plus the soundtrack when the current model can hear audio. '
      + `One call covers up to ${MAX_CLIP_SECONDS / 60} minutes, so read longer files in ranges, and look closer at a moment with a short range, a higher fps, or a crop. `
      + 'Evenly spread frames can miss brief events, so scan at a higher fps before you say something did not happen.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        file_path: { type: 'string', description: 'Path to the audio or video file.' },
        question: { type: 'string', description: 'What to find out. Some models answer this directly instead of returning the media.' },
        start_seconds: { type: 'number', minimum: 0, description: 'Start of the range. Defaults to the beginning.' },
        end_seconds: { type: 'number', description: 'End of the range. Defaults to the end of the file.' },
        frames: { type: 'integer', minimum: 1, maximum: MAX_FRAMES, description: `Video frames to return, spread evenly over the range. Defaults to ${DEFAULT_FRAMES}.` },
        fps: { type: 'number', maximum: MAX_FPS, description: `Frames per second to return instead of a frame count, up to ${MAX_FRAMES} frames per call.` },
        crop: {
          type: 'object',
          additionalProperties: false,
          description: 'Part of the picture to zoom into, in source pixels from the top left.',
          properties: { x: { type: 'integer' }, y: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' } },
          required: ['x', 'y', 'width', 'height'],
        },
      },
      required: ['file_path'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render,
      presentationMeta: (_args, value) => ({ path: value.path }),
    },
    timeoutMs: 15 * 60_000,
    isConcurrencySafe: () => true,
    presentCall: args => ({
      card: 'generic',
      title: `Read media ${args?.file_path ?? ''}`,
      kind: 'read',
      ...typeof args?.file_path === 'string' && { locations: [{ path: args.file_path }] },
    }),
    async execute(rawArgs, exec) {
      const args = parseArgs(rawArgs);
      const { signal } = exec;
      if (!kindOf(args.path)) throw new MediaError(`${extname(args.path) || 'this file type'} is not a supported audio or video format`);

      const routed = exec.agent?.session.requestHeader()?.config ?? exec.agent?.options;
      if (!routed?.provider || !routed.model) throw new MediaError('the current model could not be determined');
      const { provider, model, reasoningEffort } = routed;
      const llm = ctx.get('llm');
      const attachments = ctx.get('attachments');
      const { inputModalities = [] } = await llm.resolveModelInfo(provider, model, signal);
      const native = isNative(provider);
      const hears = native || inputModalities.includes('audio');
      const sees = native || inputModalities.includes('image');

      const cwd = exec.agent && await ctx.get('workingDirectory')?.ensure(exec.agent, signal);
      const target = await ctx.fs.resolve(args.path, { ...cwd && { cwd }, signal });
      const info = await ctx.fs.stat(target, signal);
      if (info?.type !== 'file') throw new MediaError(`cannot read "${target.displayPath}": ${info ? 'not a regular file' : 'not found'}`);
      // ffmpeg opens the path itself, so let the filesystem policy refuse it first.
      await ctx.fs.readByteRange(target, { offset: 0, length: 1 }, signal);
      const path = ctx.fs.processPath(target);

      const media = await ffmpeg.probe(path, signal);
      if (!hears && !(sees && media.video)) {
        throw new MediaError(`${model} cannot ${media.video ? 'watch video' : 'hear audio'} on this connection. Switch to a model that accepts it`);
      }
      const range = clipRange(args, media.seconds);
      const crop = checkCrop(args.crop, media.video);
      const name = basename(target.displayPath, extname(target.displayPath));
      const value = {
        path,
        kind: media.video ? 'Video' : 'Audio',
        duration: round(media.seconds),
        start: round(range.start),
        end: round(range.end),
        ...media.video && { size: `${media.video.width}x${media.video.height}` },
        frames: [],
        notes: range.shortened ? [`Only the first ${MAX_CLIP_SECONDS / 60} minutes of the requested range are included. Call again with start_seconds ${round(range.end)} for more.`] : [],
      };

      if (native) {
        const data = media.video
          ? await ffmpeg.video(path, { ...range, crop, maxBytes: MAX_VIDEO_BYTES }, signal)
          : await ffmpeg.audio(path, range, signal);
        if (!data) throw new MediaError('there is no sound in this range');
        const clip = await attachments.saveFile({ name: `${name}.${media.video ? 'mp4' : 'mp3'}`, data });
        const offset = range.start > 0 ? ` This clip starts ${value.start}s into the original file, so add that to every timestamp.` : '';
        const route = { provider, model, ...reasoningEffort && { reasoningEffort } };
        return { ...value, answer: await ask(llm, route, clip, args.question + offset, signal) };
      }

      if (media.video && sees) {
        const { times, next } = planFrames(args, range);
        const images = await ffmpeg.frames(path, times, { crop, edge: times.length <= 4 ? 2048 : 1024 }, signal);
        for (const { at, data } of images) {
          value.frames.push({ at, image: await attachments.saveImage({ data, mediaType: 'image/jpeg', name: `${name} ${at}s.jpg` }) });
        }
        if (images.length < times.length) value.notes.push(`${times.length - images.length} requested frames have no picture, so they are missing.`);
        if (next !== undefined) value.notes.push(`Frames stop at the ${MAX_FRAMES} frame limit. Call again with start_seconds ${next} for the rest.`);
      }
      if (media.audio && hears) {
        const data = await ffmpeg.audio(path, range, signal);
        if (data) value.audio = await attachments.saveFile({ name: `${name}.mp3`, data });
        else value.notes.push('The soundtrack has nothing in this range.');
      } else if (media.audio) {
        value.notes.push(`The file has sound, but ${model} cannot hear audio on this connection, so nothing about the sound is known.`);
      }
      return value;
    },
  };
}
