// What an app that comes with its key meets first, whatever it wants (micropub.ts, microsub.ts). Core gets these requests
// directly (Caddyfile, cloudron/nginx.conf): there is no cookie, only the app's key.
import type { Context, MiddlewareHandler } from 'hono'
import type { StatusCode } from 'hono/utils/http-status'
import type { Service } from '../domain/service.ts'
import { DomainError, type User } from '../domain/types.ts'
import { deviceKey, sessionOf, type App, type Apps, type Right } from './store.ts'

const MAX_FIELDS = 1000 // far more than a post has; Node reads a form of many empty fields for seconds
export const OPEN = { 'cache-control': 'no-store' }

export class Refused extends Error {
  status: 400 | 401 | 403 | 404 | 409 | 413 | 429
  code: string
  constructor(status: Refused['status'], code: string, why: string) {
    super(why)
    this.status = status
    this.code = code
  }
}
export const wrong = (why: string): Refused => new Refused(400, 'invalid_request', why)

export const say = (c: Context, status: StatusCode, code: string, why: string): Response => {
  c.status(status)
  if (status === 401) c.header('www-authenticate', 'Bearer')
  return c.json({ error: code, error_description: why }, undefined, OPEN)
}
export const refusal = (c: Context, err: unknown): Response => {
  if (err instanceof Refused) return say(c, err.status, err.code, err.message)
  if (err instanceof DomainError) return say(c, 400, 'invalid_request', err.message)
  throw err
}
export const answers = (work: (c: Context) => Promise<Response>) => (c: Context): Promise<Response> => work(c).catch((err) => refusal(c, err))

export const fieldsOf = (text: string): URLSearchParams => {
  if (text.split('&', MAX_FIELDS + 1).length > MAX_FIELDS) throw wrong('That form has too many fields.')
  return new URLSearchParams(text)
}

const DOES: Record<Right, string> = { create: 'post', update: 'change posts', delete: 'delete posts', media: 'add pictures', read: 'read your channels', follow: 'change what you follow', channels: 'change your channels' }
// status: Micropub says 401, so that the app can ask for more. Readers take a 401 for a key that has ended.
export const need = (a: App, right: Right, status: 401 | 403 = 401): void => {
  if (!a.rights.includes(right)) throw new Refused(status, 'insufficient_scope', `You did not allow this app to ${DOES[right]}.`)
}

// A limit that holds for whoever acts: known only now.
export const limited = async (c: Context, limit: MiddlewareHandler, work: () => Promise<Response>): Promise<Response> => {
  const res = await limit(c, async () => { c.res = await answers(work)(c) }) // an answer, not a throw: what is refused gives its place back
  return res ?? c.res
}

// Whose app it is. The key stands in the header or, in a form, in the body, never in the address.
export const createDoor = ({ apps, service }: { apps: Apps; service: Service }) => async (c: Context, inBody?: string): Promise<{ app: App; me: User }> => {
  const header = /^Bearer +(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1]
  if (header && inBody) throw wrong('Send the key once: in the header or in the form.')
  const key = header ?? inBody
  if (!key) throw new Refused(401, 'unauthorized', 'An access token is needed.')
  const found = apps.byKey(key), me = found ? await service.getUser(found.memberId) : undefined
  if (!found || !me) throw new Refused(401, 'invalid_token', 'RSC does not know this access token. The app may have been removed there.')
  if (!service.people.isVisible(me.id)) throw new Refused(403, 'forbidden', 'This account may not use apps.')
  c.set('coreUser', me)
  c.set('sessionIsAnonymous', false)
  c.set('sessionId', sessionOf(found.id))
  if (found.networks) c.set('appDevice', deviceKey(key))
  return { app: found, me }
}
