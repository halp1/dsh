import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

// Playlist-style demuxers stay out: they can make ffmpeg open other local files or URLs.
const INPUT_GUARD = [
  '-protocol_whitelist', 'file',
  '-format_whitelist', 'mov,matroska,webm,avi,flv,mpeg,mpegts,asf,mp3,wav,w64,aiff,flac,ogg,aac,caf,amr',
];
const TIMEOUT_MS = 5 * 60_000;
const PARALLEL_FRAMES = 6;

const cropFilter = crop => crop ? `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},` : '';

export class MediaError extends Error {
  name = 'MediaError';
}

export class Ffmpeg {
  constructor({ ffmpegPath = 'ffmpeg', ffprobePath = 'ffprobe' } = {}) {
    this.ffmpegPath = ffmpegPath;
    this.ffprobePath = ffprobePath;
  }

  #run(command, args, signal) {
    // Apps launched from Finder do not inherit the shell PATH.
    const PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(delimiter);
    return new Promise((resolve, reject) => {
      execFile(command, args, {
        encoding: 'buffer', env: { PATH }, maxBuffer: 64 * 1024 * 1024, signal, timeout: TIMEOUT_MS,
      }, (error, stdout, stderr) => {
        if (!error) resolve(stdout);
        else if (signal?.aborted) reject(signal.reason);
        else if (error.code === 'ENOENT') reject(new MediaError(`${command} is not installed, so audio and video cannot be read`));
        else if (error.killed) reject(new MediaError(`${command} did not finish within ${TIMEOUT_MS / 60_000} minutes`));
        else reject(new MediaError(`cannot decode this file: ${stderr.toString().trim().split('\n').at(-1) || error.message}`));
      });
    });
  }

  async probe(path, signal) {
    const info = JSON.parse(await this.#run(this.ffprobePath, [
      '-v', 'error', ...INPUT_GUARD, '-show_format', '-show_streams', '-of', 'json', path,
    ], signal));
    const streams = info.streams ?? [];
    // Album art is stored as a video stream.
    const video = streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
    const audio = streams.some(stream => stream.codec_type === 'audio');
    const seconds = [info.format?.duration, ...streams.map(stream => stream.duration)].map(Number).find(value => value > 0);
    if (!video && !audio) throw new MediaError('this file has no audio or video');
    if (!seconds) throw new MediaError('this file does not report a duration');
    if (!video) return { seconds, audio };
    // ffmpeg applies the rotation phones record, so report the size it decodes to.
    const sideways = (video.side_data_list ?? []).some(data => Math.abs(data.rotation ?? 0) % 180 === 90);
    const [width, height] = sideways ? [video.height, video.width] : [video.width, video.height];
    return { seconds, audio, video: { width, height } };
  }

  /** Mono MP3, the one format every audio route accepts. Undefined when the range is past the end of the sound. */
  async audio(path, { start = 0, seconds }, signal) {
    const data = await this.#run(this.ffmpegPath, [
      '-v', 'error', '-nostdin', ...INPUT_GUARD, '-ss', String(start), '-i', path, '-t', String(seconds),
      '-vn', '-ac', '1', '-ar', '24000', '-b:a', '64k', '-f', 'mp3', 'pipe:1',
    ], signal);
    // With no samples ffmpeg still writes an ID3 tag.
    return data.length < 200 ? undefined : data;
  }

  async #frame(path, at, { edge, crop }, signal) {
    const data = await this.#run(this.ffmpegPath, [
      '-v', 'error', '-nostdin', ...INPUT_GUARD, '-ss', String(at), '-i', path, '-frames:v', '1',
      '-vf', `${cropFilter(crop)}scale='min(${edge},iw)':'min(${edge},ih)':force_original_aspect_ratio=decrease`,
      '-q:v', '4', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
    ], signal);
    return data.length === 0 ? undefined : { at, data };
  }

  /** JPEG frames as `{at, data}`. Times that do not decode are left out, since sound can outlast the picture. */
  async frames(path, times, { edge = 1024, crop } = {}, signal) {
    const frames = [];
    let failure = new MediaError('no frames could be decoded in this range');
    for (let index = 0; index < times.length; index += PARALLEL_FRAMES) {
      frames.push(...await Promise.all(times.slice(index, index + PARALLEL_FRAMES)
        .map(at => this.#frame(path, at, { edge, crop }, signal).catch((error) => {
          signal?.throwIfAborted();
          failure = error;
        }))));
    }
    const decoded = frames.filter(Boolean);
    if (decoded.length === 0) throw failure;
    return decoded;
  }

  /** MP4 sized to stay below maxBytes. */
  async video(path, { start = 0, seconds, maxBytes, crop }, signal) {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-media-'));
    try {
      const output = join(directory, 'clip.mp4');
      const long = seconds > 120;
      const edge = long ? 640 : 1280;
      const bitrate = Math.min(2_500_000, Math.floor(maxBytes * 8 * 0.8 / seconds) - 48_000);
      await this.#run(this.ffmpegPath, [
        '-v', 'error', '-nostdin', ...INPUT_GUARD, '-ss', String(start), '-i', path, '-t', String(seconds),
        '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', `${cropFilter(crop)}fps=${long ? 4 : 24},scale='min(${edge},iw)':'min(${edge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
        '-b:v', String(bitrate), '-maxrate', String(bitrate), '-bufsize', String(bitrate * 2),
        '-c:a', 'aac', '-ac', '1', '-b:a', '48k', '-movflags', '+faststart', output,
      ], signal);
      const data = await readFile(output);
      if (data.length > maxBytes) throw new MediaError('the clip is too large to send, so choose a shorter range');
      return data;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
