/**
 * How a reply places a card: a fenced block whose language is `visualize` and
 * whose body is the card's file name, as the tool result spells it out.
 *
 * @module @nagi-ovo/dsh-visualize/embed
 */

/** Fence language that places a card in a reply. */
export const EMBED_LANG = 'visualize'

/**
 * The name a reply refers to a card by. Every patch keeps it.
 * @param path - card path from the tool result, or a reference that is already a bare name.
 * @returns the file name.
 */
export function cardRef(path: string): string {
  return path.trim().split(/[\\/]/u).at(-1) ?? ''
}

/**
 * The exact Markdown that places a card.
 * @param path - card path.
 * @returns the fenced block.
 */
export function embedFence(path: string): string {
  return `\`\`\`${EMBED_LANG}\n${cardRef(path)}\n\`\`\``
}

const FENCE = new RegExp(String.raw`^[ \t>]*(\x60{3,}|~{3,})[ \t]*${EMBED_LANG}\b[^\n]*\n([^\n]+)\n[ \t>]*\1`, 'gimu')

/**
 * Cards a reply places.
 * @param text - the reply's Markdown.
 * @returns the referenced card names.
 */
export function embeddedRefs(text: string): string[] {
  return [...text.matchAll(FENCE)].map(match => cardRef(match[2]!.replace(/^[ \t>]+/u, '')))
}
