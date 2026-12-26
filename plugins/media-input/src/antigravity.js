import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ANTIGRAVITY = 'antigravity-acp';
const PATCHED = Symbol.for('dsh-plugin-media-input.prompt');

/**
 * dsh-bundle-antigravity-acp only forwards text and images, although its server
 * accepts audio and video. Wrap the one method that sends a prompt.
 * @returns a disposer, or undefined when the bundle is absent.
 */
export async function patchAntigravity(library, profileDir) {
  let entry;
  try {
    entry = createRequire(join(profileDir, 'package.json')).resolve('dsh-bundle-antigravity-acp');
  } catch {
    return undefined;
  }
  const { AgentLink } = await import(pathToFileURL(join(dirname(entry), 'protocol/agent-link.js')).href);
  const { prototype } = AgentLink;
  const original = prototype.prompt[PATCHED] ?? prototype.prompt;
  if (typeof original !== 'function') throw new Error('dsh-bundle-antigravity-acp no longer has AgentLink.prompt');
  const prompt = async function (params, options) {
    return original.call(this, { ...params, prompt: await library.withAcpMedia(params.prompt) }, options);
  };
  prompt[PATCHED] = original;
  prototype.prompt = prompt;
  return () => {
    if (prototype.prompt === prompt) prototype.prompt = original;
  };
}
