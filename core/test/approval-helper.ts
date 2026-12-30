import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { createEventBus } from '../src/domain/bus.ts'
import { createService } from '../src/domain/service.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { createLogicalStore } from '../src/logical/store.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { createApp } from '../src/api/app.ts'
import { WebmentionStore } from '../src/webmentions/store.ts'
import type { WebmentionRouteDeps } from '../src/webmentions/routes.ts'
import type { Cards } from '../src/cards/cards.ts'
import type { WebsiteClient } from '../src/domain/website-login.ts'
import type { ProfileTools } from '../src/api/profile-routes.ts'
import { makeAuth, fakeMailer, uniqueIp, registeredSession, anonSession } from './auth-helper.ts'

export const PUB = 'https://rsc.test'
export async function makeTestApp({ publicUrl = PUB, ...over }: { cards?: Cards; profiles?: ProfileTools; publicUrl?: string | null; webmentions?: Partial<WebmentionRouteDeps>; website?: WebsiteClient } = {}) {
  const repo = await createSqliteRepository(':memory:')
  const bus = createEventBus()
  const db = createDatabaseContext(repo.raw)
  const store = createLogicalStore(db, { publicUrl })
  const service = createService(repo, bus, publicUrl, store)
  const { sent, mailer } = fakeMailer()
  const adminEmails = new Set(['boss@x.test'])
  const auth = makeAuth(repo, mailer, false, adminEmails, over.website)
  const webmentions: WebmentionRouteDeps = { store: new WebmentionStore(repo.raw), publicUrl, wake: () => {}, ...over.webmentions }
  const app = createApp({
    service, bus, token: 'secret', auth, users: repo, adminEmails,
    feeds: { publicUrl, hubUrl: null, rssCloud: false },
    sources: { service: createSourceService(repo, publicUrl), repo: repo.sources },
    logical: { store, acquisition: createAcquisition({ db }) },
    ...over,
    webmentions,
  })
  const send = (method: string, path: string, cookie = '', body?: unknown) =>
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json', origin: 'http://web.test', 'x-forwarded-for': uniqueIp(), ...(cookie ? { cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const me = async (cookie: string) => (await (await send('GET', '/me', cookie)).json()) as { user: { id: string; handle: string; displayName: string }; isWaiting: boolean }
  return {
    app, repo, bus, db, store, service, auth, sent, mailer, send, me, webmentions: webmentions.store,
    guest: () => anonSession(app),
    register: (email: string) => registeredSession(app, email, repo),
    admin: () => registeredSession(app, 'boss@x.test', repo),
  }
}
