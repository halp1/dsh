import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchCodexModels } from '../src/providers/codex.js'
import { sanitizeSnapshot } from '../src/providers/catalog-store.js'
import { toResponsesInput } from '../src/translate/responses.js'
import type { TranslatableMessage } from '../src/translate/resolved.js'

test('Codex audio support is discovered per model and survives the persisted catalog', async () => {
  const fetchFn = async (): Promise<Response> => Response.json({ models: [
    { slug: 'hears', input_modalities: ['text', 'image', 'audio'] },
    { slug: 'deaf', input_modalities: ['text', 'image'] },
  ] })
  const models = await fetchCodexModels({ accessToken: 'a', refreshToken: 'r', expiresAt: 1, accountId: 'x' }, fetchFn)
  assert.deepEqual(models.map(model => model.inputModalities), [['text', 'image', 'audio'], undefined])
  assert.deepEqual(sanitizeSnapshot({ at: 1, models })?.models, models)
})

test('audio reaches the Responses wire from messages and tool results', () => {
  const audio = { type: 'audio', mediaType: 'audio/mpeg', dataBase64: 'QQ==' } as const
  const wire = { type: 'input_audio', audio_url: 'data:audio/mpeg;base64,QQ==' }
  const messages = [
    { role: 'user', content: [audio] },
    { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'clip' }, audio] },
  ] as TranslatableMessage[]
  assert.deepEqual(toResponsesInput(messages).input, [
    { type: 'message', role: 'user', content: [wire] },
    { type: 'function_call_output', call_id: 'call_1', output: 'clip' },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Media from tool result call_1:' }, wire] },
  ])
})
