import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const AUDIO = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.oga', '.opus', '.aif', '.aiff', '.caf', '.amr', '.weba']);
const VIDEO = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.mpg', '.mpeg', '.m2ts', '.flv', '.wmv', '.3gp']);
const PASSTHROUGH = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime' };

/** Longest clip one call may send. OpenAI rejects longer recordings. */
export const MAX_CLIP_SECONDS = 20 * 60;
/** Antigravity rejects media above 20 MB. */
export const MAX_VIDEO_BYTES = 19_000_000;
const MAX_PROMPT_BYTES = 38_000_000;
const MAX_HANDLES = 4096;
const MAX_CACHED = 12;

export const kindOf = (name) => {
  const extension = extname(name).toLowerCase();
  return AUDIO.has(extension) ? 'audio' : VIDEO.has(extension) ? 'video' : undefined;
};

const digestOf = ref => String(ref.attachmentId).slice('sha256:'.length, 'sha256:'.length + 8);
const omitted = (ref, reason) => `[${JSON.stringify(ref.name)} was not sent with this request: ${reason} Use read_media on its saved path if you need it.]`;

/**
 * DSH replaces every attached file with a line of text before an adapter runs.
 * The library remembers which file each of those lines stands for, so an
 * adapter can put the media back. Only text generated for a real attachment matches.
 */
export class MediaLibrary {
  #handles = new Map();
  #cache = new Map();

  constructor({ handleOf, pathOf, ffmpeg, warn = () => {} }) {
    Object.assign(this, { handleOf, pathOf, ffmpeg, warn });
  }

  observe(messages) {
    for (const message of messages) {
      for (const block of message.content) {
        if (block.type !== 'file' || !kindOf(block.attachment.name)) continue;
        const text = this.handleOf(block.attachment);
        this.#handles.delete(text);
        this.#handles.set(text, block.attachment);
      }
    }
    while (this.#handles.size > MAX_HANDLES) this.#handles.delete(this.#handles.keys().next().value);
  }

  /** Attachments whose handle appears in serialized prompt text, in order. */
  #within(text) {
    const digests = new Set(Array.from(text.matchAll(/sha256:([0-9a-f]{8})\)/g), match => match[1]));
    if (digests.size === 0) return [];
    const found = [];
    for (const [handle, ref] of this.#handles) {
      if (!digests.has(digestOf(ref))) continue;
      const at = Math.max(text.indexOf(handle), text.indexOf(JSON.stringify(handle).slice(1, -1)));
      if (at >= 0) found.push({ at, ref });
    }
    return found.sort((a, b) => a.at - b.at).map(entry => entry.ref);
  }

  /** Encoded media for one attachment, or the reason it cannot be sent. */
  #load(ref, kind) {
    const key = `${kind}:${ref.attachmentId}`;
    let entry = this.#cache.get(key);
    this.#cache.delete(key);
    entry ??= this.#encode(ref, kind).catch((error) => {
      this.warn(`cannot send ${ref.name}: ${error.message}`);
      return { reason: `${error.message}.` };
    });
    this.#cache.set(key, entry);
    if (this.#cache.size > MAX_CACHED) this.#cache.delete(this.#cache.keys().next().value);
    return entry;
  }

  async #encode(ref, kind) {
    const path = this.pathOf(ref);
    if (!path) throw new Error('its saved copy is not available');
    const { seconds, video, audio } = await this.ffmpeg.probe(path);
    if (seconds > MAX_CLIP_SECONDS) return { reason: `it is longer than ${MAX_CLIP_SECONDS / 60} minutes.` };
    if (kind === 'video' && video) {
      const mediaType = PASSTHROUGH[extname(ref.name).toLowerCase()];
      const data = mediaType && ref.bytes <= MAX_VIDEO_BYTES
        ? await readFile(path)
        : await this.ffmpeg.video(path, { seconds, maxBytes: MAX_VIDEO_BYTES });
      return { type: 'video', mediaType: mediaType && ref.bytes <= MAX_VIDEO_BYTES ? mediaType : 'video/mp4', data: data.toString('base64'), seconds };
    }
    if (!audio) return { reason: 'it has no sound.' };
    const data = await this.ffmpeg.audio(path, { seconds });
    return { type: 'audio', mediaType: 'audio/mpeg', data: data.toString('base64'), seconds };
  }

  /** Load the newest attachments that fit the limit and explain the rest. */
  async #select(refs, kindFor, limit, sizeOf) {
    const selected = new Map();
    let left = limit;
    for (const ref of [...refs].reverse()) {
      if (selected.has(ref.attachmentId)) continue;
      const media = await this.#load(ref, kindFor(ref));
      const size = media.reason ? 0 : sizeOf(media);
      if (size > left) selected.set(ref.attachmentId, { reason: 'newer media already fills the request.' });
      else selected.set(ref.attachmentId, media);
      if (size <= left) left -= size;
    }
    return selected;
  }

  /**
   * For adapters whose model hears audio: follow each attached recording's text
   * with `{type: 'audio', mediaType, dataBase64}`. Accepts nested tool results.
   */
  async withAudio(messages) {
    const refOf = (block) => {
      const ref = block.type === 'text' ? this.#handles.get(block.text) : undefined;
      return ref && kindOf(ref.name) === 'audio' ? ref : undefined;
    };
    const refs = [];
    const collect = (block) => {
      if (block.type === 'tool-result') block.content.forEach(collect);
      else if (refOf(block)) refs.push(refOf(block));
    };
    const eligible = message => message.role !== 'assistant' && message.role !== 'system';
    for (const message of messages) if (eligible(message)) message.content.forEach(collect);
    if (refs.length === 0) return messages;

    const selected = await this.#select(refs, () => 'audio', MAX_CLIP_SECONDS, media => media.seconds);
    const sent = new Set();
    const expand = (block) => {
      if (block.type === 'tool-result') return [{ ...block, content: block.content.flatMap(expand) }];
      const ref = refOf(block);
      if (!ref || sent.has(ref.attachmentId)) return [block];
      sent.add(ref.attachmentId);
      const media = selected.get(ref.attachmentId);
      return [block, media.reason
        ? { type: 'text', text: omitted(ref, media.reason) }
        : { type: 'audio', mediaType: media.mediaType, dataBase64: media.data }];
    };
    return messages.map(message => eligible(message) ? { ...message, content: message.content.flatMap(expand) } : message);
  }

  /** Add native audio and video blocks to an Agent Client Protocol prompt. */
  async withAcpMedia(prompt) {
    const refs = prompt.map(block => block.type === 'text' ? this.#within(block.text) : []);
    if (refs.every(list => list.length === 0)) return prompt;
    const selected = await this.#select(refs.flat(), ref => kindOf(ref.name), MAX_PROMPT_BYTES, media => media.data.length * 0.75);
    const sent = new Set();
    return prompt.flatMap((block, index) => [block, ...refs[index].flatMap((ref) => {
      if (sent.has(ref.attachmentId)) return [];
      sent.add(ref.attachmentId);
      const media = selected.get(ref.attachmentId);
      if (media.reason) return [{ type: 'text', text: omitted(ref, media.reason) }];
      const label = { type: 'text', text: `Content of ${JSON.stringify(ref.name)}:` };
      return media.type === 'audio'
        ? [label, { type: 'audio', mimeType: media.mediaType, data: media.data }]
        : [label, { type: 'resource', resource: { uri: `file:///${encodeURIComponent(ref.name)}`, mimeType: media.mediaType, blob: media.data } }];
    })]);
  }
}
