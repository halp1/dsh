import { isAuthorized } from './auth.ts'
import { BodyTooLarge, InvalidBeat, parseBeat, readBody } from './validation.ts'

export { Heartbeat } from './heartbeat.ts'

const METHODS = ['GET', 'PUT', 'DELETE']

export default {
  async fetch(request, env, ctx): Promise<Response> {
    if (new URL(request.url).pathname !== '/beat') return new Response(null, { status: 404 })
    if (!METHODS.includes(request.method)) {
      return new Response(null, { status: 405, headers: { Allow: METHODS.join(', ') } })
    }
    if (!(await isAuthorized(request, env.HEARTBEAT_TOKEN))) {
      return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } })
    }

    const heartbeat = ctx.exports.Heartbeat.getByName('default')
    if (request.method === 'GET') return Response.json(await heartbeat.status())
    if (request.method === 'DELETE') {
      await heartbeat.disarm()
      return new Response(null, { status: 204 })
    }

    try {
      await heartbeat.beat(parseBeat(await readBody(request), Date.now()))
    } catch (error) {
      if (error instanceof InvalidBeat) return Response.json({ error: error.message }, { status: 400 })
      if (error instanceof BodyTooLarge) return new Response(null, { status: 413 })
      throw error
    }
    return new Response(null, { status: 204 })
  },
} satisfies ExportedHandler<Env>
