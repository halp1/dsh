/**
 * dsh-plugin-media-input: audio and video input for the models in DSH.
 * @module dsh-plugin-media-input
 */

import { ANTIGRAVITY, patchAntigravity } from './antigravity.js';
import { Ffmpeg } from './ffmpeg.js';
import { MediaLibrary } from './library.js';
import { readMediaTool } from './tool.js';

export const name = 'media-input';
export const inject = ['llm', 'attachments', 'tools', 'fs'];

export async function apply(ctx, config = {}) {
  const warn = message => ctx.logger.warn(`media-input: ${message}`);
  const ffmpeg = new Ffmpeg(config ?? {});
  const library = new MediaLibrary({
    ffmpeg,
    warn,
    handleOf: ref => ctx.llm.fileRequestText(ref),
    pathOf: ref => ctx.attachments.fileHostPath(ref),
  });

  let native = false;
  const profile = ctx.get('profileContext')?.dir;
  const restore = profile && await patchAntigravity(library, profile).catch(error => warn(`Gemini gets no native media: ${error.message}`));
  if (restore) {
    native = true;
    ctx.effect(() => restore, 'media-input antigravity prompt');
  }

  ctx.on('llm/stream', (options, next) => {
    library.observe(options.messages);
    return next();
  });
  ctx.provide('mediaInput', { withAudio: messages => library.withAudio(messages) });
  ctx.tools.register(readMediaTool({ ctx, ffmpeg, isNative: provider => native && provider === ANTIGRAVITY }));
}
