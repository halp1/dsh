import { createHash } from 'node:crypto';
import { stat, unlink } from 'node:fs/promises';

/**
 * Lends screenshots to the DSH attachment store for the length of one request.
 *
 * Adapters only read images from that store, and it never deletes anything, so
 * each object is removed once the last request using it ends. An object that
 * was there before the request belongs to a conversation and is kept.
 */
export class ScreenshotLoans {
  #loans = new Map();

  constructor(attachments, logger) {
    this.attachments = attachments;
    this.logger = logger;
  }

  /** @returns the attachment reference and a function that ends the loan. */
  async borrow({ data, mediaType }) {
    const key = createHash('sha256').update(data).digest('hex');
    let loan = this.#loans.get(key);
    if (loan === undefined) {
      loan = { users: 0, saved: this.#save({ data, mediaType }) };
      this.#loans.set(key, loan);
    }
    loan.users += 1;
    const release = async () => {
      loan.users -= 1;
      if (loan.users > 0) return;
      this.#loans.delete(key);
      const saved = await loan.saved.catch(() => undefined);
      if (saved?.path === undefined) return;
      await unlink(saved.path).catch((error) => {
        if (error.code !== 'ENOENT') this.logger.warn(`opensky-bridge: could not delete a screenshot: ${error.message}`);
      });
    };
    try {
      return { ref: (await loan.saved).ref, release };
    } catch (error) {
      await release();
      throw error;
    }
  }

  async #save(image) {
    const startedAt = Date.now();
    const [ref] = await this.attachments.saveImages([image]);
    const path = this.attachments.imageHostPath(ref);
    if (path === undefined) return { ref };
    const { birthtimeMs } = await stat(path);
    return birthtimeMs >= startedAt ? { ref, path } : { ref };
  }
}
