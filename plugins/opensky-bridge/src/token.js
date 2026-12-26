import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Read the bridge key, creating it on first use. */
export async function loadToken(path) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(path, `dsh-${randomBytes(24).toString('hex')}`, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const token = (await readFile(path, 'utf8')).trim();
  if (token.length < 16) throw new Error(`opensky-bridge: ${path} holds no usable key, delete it to create a new one`);
  return token;
}

const digest = value => createHash('sha256').update(value).digest();

export function authorized(header, token) {
  const match = /^Bearer (.+)$/i.exec(header ?? '');
  return match !== null && timingSafeEqual(digest(match[1].trim()), digest(token));
}
