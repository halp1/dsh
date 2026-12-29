import { DurableObject } from 'cloudflare:workers'
import type { Beat, PushRequest } from './validation.ts'

const SEND_TIMEOUT_MS = 15_000
// Workers queue further connections, and a queued fetch would use up its timeout while waiting.
const MAX_CONNECTIONS = 6

interface State {
  phase: 'idle' | 'armed' | 'firing'
  // Changes on every beat and disarm, so a finishing alarm can tell whether it still owns the state.
  generation: number
  firesAt: number | null
  expiresAt: number
  requests: PushRequest[]
  lastBeatAt: number | null
  lastFiredAt: number | null
}

export interface Status {
  armed: boolean
  lastBeatAt: number | null
  firesAt: number | null
  lastFiredAt: number | null
}

const DISARMED = { phase: 'idle', firesAt: null, expiresAt: 0, requests: [] } satisfies Partial<State>

const INITIAL: State = { ...DISARMED, generation: 0, lastBeatAt: null, lastFiredAt: null }

export class Heartbeat extends DurableObject<Env> {
  async beat({ graceSeconds, expiresAt, requests }: Beat): Promise<void> {
    const now = Date.now()
    const firesAt = now + graceSeconds * 1000
    this.#update({
      phase: 'armed',
      generation: this.#read().generation + 1,
      firesAt,
      expiresAt,
      requests,
      lastBeatAt: now,
    })
    await this.ctx.storage.setAlarm(firesAt)
  }

  async disarm(): Promise<void> {
    this.#update({ ...DISARMED, generation: this.#read().generation + 1 })
    await this.ctx.storage.deleteAlarm()
  }

  status(): Status {
    const { phase, lastBeatAt, firesAt, lastFiredAt } = this.#read()
    const armed = phase === 'armed'
    return { armed, lastBeatAt, firesAt: armed ? firesAt : null, lastFiredAt }
  }

  override async alarm(): Promise<void> {
    const { phase, generation, firesAt, expiresAt, requests } = this.#read()
    const now = Date.now()

    // A beat can land after this alarm was dispatched but before it runs.
    if (phase === 'armed' && firesAt !== null && now < firesAt) {
      await this.ctx.storage.setAlarm(firesAt)
      return
    }
    // A leftover firing phase means an earlier attempt died mid-send, so its requests may already be out.
    if (phase !== 'armed' || now >= expiresAt) {
      this.#update(DISARMED)
      return
    }

    // The output gate holds the fetches below until this claim is durable.
    this.#update({ phase: 'firing', lastFiredAt: now })
    for (let i = 0; i < requests.length; i += MAX_CONNECTIONS) {
      await Promise.all(requests.slice(i, i + MAX_CONNECTIONS).map(send))
    }
    if (this.#read().generation === generation) this.#update(DISARMED)
  }

  #read(): State {
    return this.ctx.storage.kv.get<State>('state') ?? INITIAL
  }

  #update(patch: Partial<State>): void {
    this.ctx.storage.kv.put('state', { ...this.#read(), ...patch })
  }
}

async function send({ endpoint, headers, body }: PushRequest): Promise<void> {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
    console.log({ event: 'push', status: response.status })
    await response.body?.cancel()
  } catch {
    // The error text can contain the endpoint.
    console.error({ event: 'push', status: null })
  }
}
