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
    return { seconds, audio, ...video && { video: { width: video.width, height: video.height } } };
  }

  /** Mono MP3, the one format every audio route accepts. */
  audio(path, { start = 0, seconds }, signal) {
    return this.#run(this.ffmpegPath, [
      '-v', 'error', '-nostdin', ...INPUT_GUARD, '-ss', String(start), '-i', path, '-t', String(seconds),
      '-vn', '-ac', '1', '-ar', '24000', '-b:a', '64k', '-f', 'mp3', 'pipe:1',
    ], signal);
  }

  async frame(path, at, signal) {
    const data = await this.#run(this.ffmpegPath, [
      '-v', 'error', '-nostdin', ...INPUT_GUARD, '-ss', String(at), '-i', path, '-frames:v', '1',
      '-vf', "scale='min(1024,iw)':'min(1024,ih)':force_original_aspect_ratio=decrease",
      '-q:v', '4', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
    ], signal);
    if (data.length === 0) throw new MediaError(`no frame could be decoded at ${at.toFixed(2)}s`);
    return data;
  }

  /** MP4 sized to stay below maxBytes. */
  async video(path, { start = 0, seconds, maxBytes }, signal) {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-media-'));
    try {
      const output = join(directory, 'clip.mp4');
      const long = seconds > 120;
      const edge = long ? 640 : 1280;
      const bitrate = Math.min(2_500_000, Math.floor(maxBytes * 8 * 0.8 / seconds) - 48_000);
      await this.#run(this.ffmpegPath, [
        '-v', 'error', '-nostdin', ...INPUT_GUARD, '-ss', String(start), '-i', path, '-t', String(seconds),
        '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', `fps=${long ? 4 : 24},scale='min(${edge},iw)':'min(${edge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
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
