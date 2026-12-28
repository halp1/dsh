// Persona, prompt and chunk building for translations. Pure string assembly;
// no I/O and no service state.
import { MIN_TEXT_LIMIT, type TranslationSetupInput } from './types.ts'

/**
 * The block agy receives ONCE, when its translation conversation is created:
 * who it is, which DSH session it serves, where that session's history lives and
 * how to read it, plus a bounded digest so the first translation already has
 * context. Later translations send only the source text (see the adapter's
 * `agyTranslateSession` handling).
 */
export function buildTranslationSetup(input: TranslationSetupInput): string {
  const lang = input.targetLanguage.trim() === '' ? 'English' : input.targetLanguage.trim()
  const lines = [
    'You are a plain-language translator serving one DSH session over time. From now on I will only send you source text, and you explain it in plain language.',
    '',
    '- DSH session id: ' + (input.sessionId === '' ? '(unknown)' : input.sessionId),
  ]
  if (input.cwd !== undefined && input.cwd !== '') lines.push('- Session working directory: ' + input.cwd)
  if (input.digest !== undefined && input.digest.trim() !== '') {
    lines.push('', 'Summary of the session so far (for context only, do not translate it):', '', '<digest>', input.digest.trim(), '</digest>')
  }
  if (input.logPath !== undefined && input.logPath !== '') {
    lines.push(
      '',
      'If you need the full history, read it yourself: the raw log is at ' + input.logPath + ' (zstd-compressed JSONL, one event per line). Example:',
      "  zstd -dc '" + input.logPath + "' | jq -c 'select(.type==\"assistant/message\") | {turn:.data.turn, text:([.data.message.content[]?.text] | join(\"\"))}' | tail -40",
      'Without jq, filter line by line with python3 json.loads. Do not modify these files.',
    )
  }
  lines.push(
    '',
    'Rules:',
    '1. Each time I send the source of the current AI reply only. Explain that reply, and never substitute another answer from the history.',
    '2. Write in plain, conversational ' + lang + ', as if explaining it to a colleague in person. Use short, natural sentences. No headings, no bullet lists, no report format.',
    '3. Avoid jargon, abbreviations, and stiff connectives such as "firstly", "in summary", "therefore", or "aims to". When a technical term comes up, first say in everyday words what it does.',
    '4. Cover everything the source says: keep conclusions, conditions, and who did what. Do not drop details for brevity or add conclusions of your own.',
    '5. Output only the explanation: no preamble, no repeating what I sent, no questions back to me.',
  )
  return lines.join('\n')
}

/** The translator instruction. Kept in the user message (aux calls drop
 * `options.system` unless `forwardSystemPrompt` is on), and deliberately
 * explicit about "never invent facts": a cheerful paraphrase that adds a
 * promise the agent never made is worse than no translation at all.
 */
export function buildTranslationPrompt(text: string, targetLanguage: string, maxChars: number, sessionId?: string): string {
  const lang = targetLanguage.trim() === '' ? 'English' : targetLanguage.trim()
  const limit = Math.max(MIN_TEXT_LIMIT, Math.round(maxChars))
  // Deliberately a short instruction with NO format mandate. The earlier rule
  // list ("结论先行 / 去黑话 / 输出 Markdown …") made the model write a book
  // report: headings, bullet lists, formal register. What the reader wants is
  // the same thing said out loud, so the constraints only stop it drifting:
  // spoken register, keep the meaning, invent nothing, and answer with the
  // explanation alone. "该长就长" is explicit because the reader asked for the
  // real content volume — a long answer must not be compressed into three
  // bullet conclusions.
  const long = text.length > Math.min(2_000, Math.floor(limit / 4))
  const where = sessionId === undefined || sessionId.trim() === '' ? '' : ' (DSH session ' + sessionId.trim() + ')'
  const lines = [
    'Explain the source of the current AI reply below in plain ' + lang + ', as if talking to a colleague in person.',
    'Use short, natural sentences. Avoid jargon, abbreviations, and stiff connectives such as "firstly", "in summary", or "therefore". When a technical term comes up, first say in everyday words what it does.',
    'Cover everything the source says, at whatever length that takes. Do not compress it into a few conclusions, and do not write headings or a bulleted report.',
    'Explain only this reply' + where + ' and do not mix in other replies from the history. Do not change the meaning, add anything the source does not say, or draw conclusions for it.',
    ...(long ? ['The source is long, so work through it step by step in its own order without missing key conditions.'] : []),
    'Output only the explanation. Do not repeat what I sent or ask questions.',
    '',
    '<content>',
    text,
    '</content>',
  ]
  return lines.join('\n')
}

/**
 * Per-turn request for a BOUND translation conversation.
 *
 * The persona (`buildTranslationSetup`) goes out once, when that conversation is
 * created; every later turn receives only this line plus the source. Keeping the
 * request on every turn is what pins the model to the reply it is looking at now
 * instead of translating something it remembers from an earlier turn.
 */
export function buildTranslationRequest(text: string, targetLanguage: string, maxChars: number): string {
  const lang = targetLanguage.trim() === '' ? 'English' : targetLanguage.trim()
  const long = text.length > Math.min(2_000, Math.floor(Math.max(MIN_TEXT_LIMIT, Math.round(maxChars)) / 4))
  return [
    'Explain the source of the current AI reply below in plain ' + lang + '. Use short, natural sentences without jargon or stiff connectives such as "firstly" or "therefore", and explain technical terms in everyday words first.',
    'Cover everything the source says, in its own order and at whatever length that takes. Do not compress it into a few conclusions, and do not write headings or a bulleted report. Do not change the meaning or add anything the source does not say.',
    ...(long ? ['The source is long, so work through it step by step without missing key conditions.'] : []),
    'Explain only this reply and do not mix in earlier turns. Output only the explanation.',
    '',
    '<content>',
    text,
    '</content>',
  ].join('\n')
}

/**
 * Split long answers on paragraph boundaries. A single paragraph longer than
 * the cap is hard-split so one giant code block cannot blow the request limit.
 */
export function chunkText(text: string, maxChars: number): string[] {
  const cap = Math.max(MIN_TEXT_LIMIT, Math.round(maxChars))
  if (text.length <= cap) return [text]
  const chunks: string[] = []
  let current = ''
  for (const para of text.split(/\n{2,}/)) {
    const piece = para.trim()
    if (piece === '') continue
    if (piece.length > cap) {
      if (current !== '') {
        chunks.push(current)
        current = ''
      }
      for (let i = 0; i < piece.length; i += cap) chunks.push(piece.slice(i, i + cap))
      continue
    }
    const next = current === '' ? piece : current + '\n\n' + piece
    if (next.length > cap) {
      chunks.push(current)
      current = piece
    } else {
      current = next
    }
  }
  if (current !== '') chunks.push(current)
  return chunks.length === 0 ? [text] : chunks
}
