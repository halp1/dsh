import { randomUUID } from 'node:crypto';
import { fromFailure, HttpError } from './errors.js';
import { ScreenshotLoans } from './images.js';
import { Reply, toDshMessages, toDshTools } from './translate.js';

const MAX_REMEMBERED = 200;
/** Clients size max_tokens for the visible answer, but reasoning tokens count against it too. */
const MIN_OUTPUT_TOKENS = 4096;

/** Antigravity's terms forbid serving its harness as a raw model proxy. */
const NEVER_SERVED = new Set(['antigravity-cli']);

export class Bridge {
  /** Replies with tool calls. Their reasoning state has to go back to the model, and clients drop it. */
  #replies = new Map();

  constructor({ llm, attachments, logger, config }) {
    Object.assign(this, { llm, logger, config });
    this.loans = new ScreenshotLoans(attachments, logger);
  }

  #served() {
    return this.llm.listProviders().map(({ id }) => id).filter(id => !NEVER_SERVED.has(id));
  }

  async listModels() {
    const { providers } = this.config;
    const routes = this.#served().filter(id => providers === undefined || providers.includes(id));
    const catalogs = await Promise.all(routes.map(async (provider) => {
      try {
        return await this.llm.listModels(provider);
      } catch (error) {
        this.logger.warn(`opensky-bridge: could not list ${provider} models: ${error.message}`);
        return [];
      }
    }));
    return catalogs.flat()
      .filter(model => model.inputModalities?.includes('image'))
      .map(model => ({ id: `${model.provider}/${model.id}`, object: 'model', created: 0, owned_by: model.provider, name: model.name }));
  }

  /**
   * Run one Chat Completions request.
   * @param onText - told about visible text as it streams in.
   * @returns the finished reply.
   */
  async complete(body, signal, onText = () => {}) {
    const route = this.#route(body.model);
    const releases = [];
    const borrowImage = async (image) => {
      const { ref, release } = await this.loans.borrow(image).catch((error) => {
        throw new HttpError(400, `could not read the image: ${error.message}`);
      });
      releases.push(release);
      return ref;
    };
    try {
      const { system, messages } = await toDshMessages(body.messages, { route, borrowImage, recall: this.#recall });
      const tools = toDshTools(body.tools, body.tool_choice);
      const call = await this.llm.prepareCall(route, signal, (controls, model) => this.#controls(controls, model, body))
        .catch((error) => { throw fromFailure(error); });
      const reply = new Reply();
      for await (const chunk of call.stream({
        ...call.config,
        messages,
        signal,
        ...system === '' ? {} : { system },
        ...tools.length === 0 ? {} : { tools },
      })) {
        const text = reply.push(chunk);
        if (text !== '') onText(text);
      }
      const { finish } = reply;
      if (finish === undefined) throw new HttpError(502, 'the model stream ended early', 'STREAM_CLOSED');
      if (finish.kind === 'error' || finish.kind === 'aborted') throw fromFailure(finish.failure);
      this.#remember(route, reply);
      return reply;
    } finally {
      await Promise.all(releases.map(release => release()));
    }
  }

  #route(model) {
    if (typeof model !== 'string') throw new HttpError(400, 'model is required');
    // Model ids can contain slashes, and one provider id can prefix another.
    const provider = this.#served()
      .filter(id => model.startsWith(`${id}/`) && model.length > id.length + 1)
      .sort((a, b) => b.length - a.length)[0];
    if (provider === undefined) throw new HttpError(404, `unknown model "${model}"`, 'UNKNOWN_MODEL');
    return { provider, model: model.slice(provider.length + 1) };
  }

  #controls(controls, model, body) {
    const wanted = [body.reasoning_effort, this.config.reasoningEffort];
    const effort = wanted.find(id => model.reasoning?.efforts.some(offered => offered.id === id));
    const asked = body.max_completion_tokens ?? body.max_tokens;
    // Adapters without an output cap, such as Cursor's, can reject the control outright.
    const maxTokens = Number.isInteger(asked) && asked > 0 && model.defaultMaxTokens !== undefined
      ? Math.min(Math.max(asked, MIN_OUTPUT_TOKENS), model.defaultMaxTokens)
      : undefined;
    return {
      ...controls,
      ...effort === undefined ? {} : { reasoningEffort: effort },
      ...maxTokens === undefined ? {} : { maxTokens },
    };
  }

  #recall = (route, callId) => this.#replies.get(JSON.stringify([route.provider, route.model, callId]));

  #remember(route, reply) {
    const [first] = reply.toolCalls;
    if (first === undefined) return;
    this.#replies.set(JSON.stringify([route.provider, route.model, first.id]), reply.toMessage(route));
    if (this.#replies.size > MAX_REMEMBERED) this.#replies.delete(this.#replies.keys().next().value);
  }
}

/** The non-streamed response body. */
export function completion(model, reply) {
  const { text, toolCalls, finishReason, wireUsage } = reply;
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: { role: 'assistant', content: text || null, ...toolCalls.length === 0 ? {} : { tool_calls: toolCalls } },
      finish_reason: finishReason,
    }],
    ...wireUsage === undefined ? {} : { usage: wireUsage },
  };
}

/** Builds the events of one streamed response. */
export function chunkFactory(model) {
  const head = { id: `chatcmpl-${randomUUID()}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model };
  const event = (delta, finish = null) => ({ ...head, choices: [{ index: 0, delta, finish_reason: finish }] });
  return {
    text: content => event({ role: 'assistant', content }),
    end: ({ toolCalls, finishReason, wireUsage }) => [
      ...toolCalls.length === 0 ? [] : [event({ role: 'assistant', tool_calls: toolCalls.map((call, index) => ({ index, ...call })) })],
      event({}, finishReason),
      ...wireUsage === undefined ? [] : [{ ...head, choices: [], usage: wireUsage }],
    ],
  };
}
