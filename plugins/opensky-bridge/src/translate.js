import { randomUUID } from 'node:crypto';
import { HttpError } from './errors.js';

const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;

function textOf(content, where) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) throw new HttpError(400, `${where} content must be a string or a list of parts`);
  return content.map((part) => {
    if (part?.type !== 'text' || typeof part.text !== 'string') throw new HttpError(400, `${where} content can only hold text`);
    return part.text;
  }).join('\n');
}

async function userContent(content, borrowImage) {
  if (!Array.isArray(content)) return [{ type: 'text', text: textOf(content, 'user') }];
  const blocks = [];
  for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      blocks.push({ type: 'text', text: part.text });
    } else if (part?.type === 'image_url') {
      const match = DATA_URL.exec(part.image_url?.url ?? '');
      if (match === null) throw new HttpError(400, 'images must be base64 data URLs in PNG, JPEG, WebP or GIF format');
      const attachment = await borrowImage({ mediaType: match[1], data: new Uint8Array(Buffer.from(match[2], 'base64')) });
      blocks.push({ type: 'image', attachment });
    } else {
      throw new HttpError(400, `unsupported content part "${part?.type}"`);
    }
  }
  return blocks;
}

function assistantMessage(message, route, recall) {
  const calls = message.tool_calls ?? [];
  if (!Array.isArray(calls) || calls.some(call => typeof call?.id !== 'string' || typeof call.function?.name !== 'string')) {
    throw new HttpError(400, 'assistant tool_calls need an id and a function name');
  }
  const remembered = calls.length > 0 ? recall(route, calls[0].id) : undefined;
  if (remembered !== undefined) return remembered;
  const text = textOf(message.content, 'assistant');
  return {
    id: randomUUID(),
    role: 'assistant',
    source: { kind: 'model', ...route },
    content: [
      ...text === '' ? [] : [{ type: 'text', text }],
      ...calls.map(call => ({
        type: 'tool-call',
        id: call.id,
        name: call.function.name,
        arguments: call.function.arguments || '{}',
      })),
    ],
  };
}

/** Translate a Chat Completions message list into the `system` and `messages` of a DSH model call. */
export async function toDshMessages(input, { route, borrowImage, recall }) {
  if (!Array.isArray(input) || input.length === 0) throw new HttpError(400, 'messages must be a non-empty list');
  const system = [];
  const messages = [];
  for (const message of input) {
    switch (message?.role) {
      case 'system':
      case 'developer':
        system.push(textOf(message.content, message.role));
        break;
      case 'user':
        messages.push({ role: 'user', content: await userContent(message.content, borrowImage) });
        break;
      case 'assistant':
        messages.push(assistantMessage(message, route, recall));
        break;
      case 'tool':
        if (typeof message.tool_call_id !== 'string') throw new HttpError(400, 'tool messages need a tool_call_id');
        messages.push({
          id: randomUUID(),
          role: 'tool',
          source: { kind: 'tool', callId: message.tool_call_id },
          toolCallId: message.tool_call_id,
          content: [{ type: 'text', text: textOf(message.content, 'tool') }],
          isError: false,
        });
        break;
      default:
        throw new HttpError(400, `unsupported message role "${message?.role}"`);
    }
  }
  if (messages.length === 0) throw new HttpError(400, 'messages must include a user message');
  return { system: system.filter(Boolean).join('\n\n'), messages };
}

export function toDshTools(tools, choice) {
  if (tools == null || choice === 'none') return [];
  if (!Array.isArray(tools)) throw new HttpError(400, 'tools must be a list');
  return tools.map((tool) => {
    if (tool?.type !== 'function' || typeof tool.function?.name !== 'string') throw new HttpError(400, 'only function tools are supported');
    const { name, description = '', parameters = { type: 'object', properties: {} } } = tool.function;
    return { name, description, parameters };
  });
}

/** Collects DSH stream chunks into one reply, reporting visible text as it arrives. */
export class Reply {
  #blocks = new Map();
  usage;
  finish;
  replayState;

  /** @returns text that became visible with this chunk. */
  push(chunk) {
    switch (chunk.type) {
      case 'text-delta': {
        this.#block(chunk.index, { type: 'text', text: '' }).text += chunk.text;
        return chunk.text;
      }
      case 'reasoning-delta':
        this.#block(chunk.index, { type: 'reasoning', text: '' }).text += chunk.text;
        return '';
      case 'tool-call-delta': {
        const call = this.#block(chunk.index, { type: 'tool-call', id: chunk.id, name: '', arguments: '' });
        call.id = chunk.id;
        if (chunk.name) call.name = chunk.name;
        call.arguments += chunk.argumentsDelta;
        return '';
      }
      case 'block-end': {
        const streamed = this.#blocks.get(chunk.index)?.text ?? '';
        this.#blocks.set(chunk.index, chunk.block);
        return chunk.block.type === 'text' ? chunk.block.text.slice(streamed.length) : '';
      }
      case 'usage':
        this.usage = chunk.usage;
        return '';
      case 'finish':
        this.finish = chunk.reason;
        this.replayState = chunk.replayState;
        return '';
      default:
        return '';
    }
  }

  #block(index, initial) {
    if (!this.#blocks.has(index)) this.#blocks.set(index, initial);
    return this.#blocks.get(index);
  }

  get content() {
    return [...this.#blocks.values()];
  }

  get text() {
    return this.content.filter(block => block.type === 'text').map(block => block.text).join('');
  }

  get truncated() {
    return this.finish?.kind === 'max-tokens';
  }

  /** Tool calls in wire form. A truncated reply has none, because its arguments may be cut off. */
  get toolCalls() {
    if (this.truncated) return [];
    return this.content.filter(block => block.type === 'tool-call').map(({ id, name, arguments: args }) => ({
      id,
      type: 'function',
      function: { name, arguments: args || '{}' },
    }));
  }

  get finishReason() {
    if (this.truncated) return 'length';
    return this.toolCalls.length > 0 ? 'tool_calls' : 'stop';
  }

  get wireUsage() {
    if (this.usage === undefined) return undefined;
    const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = this.usage;
    const prompt = inputTokens + cacheReadTokens + cacheWriteTokens;
    return { prompt_tokens: prompt, completion_tokens: outputTokens, total_tokens: prompt + outputTokens };
  }

  toMessage(route) {
    return {
      id: randomUUID(),
      role: 'assistant',
      source: { kind: 'model', ...route, ...this.replayState === undefined ? {} : { replayState: this.replayState } },
      content: this.content,
    };
  }
}
