// A member's channels and what they have read (plan 2027-01-01-channels). For registered members, and always about themselves.
import type { Hono, MiddlewareHandler } from 'hono'
import { normalizeUtc } from '../logical/projector.ts'
import { ALL } from '../logical/unread.ts'
import type { FollowKind } from '../logical/channels.ts'
import type { LogicalStore } from '../logical/store.ts'
import { jsonWrite } from './app.ts'
import { registeredOnly } from './auth.ts'
import { idList, isString, readJsonBody } from './logical-routes/shared.ts'

export function mountChannelRoutes(app: Hono, { store, authed }: { store: LogicalStore; authed: MiddlewareHandler }): void {
  const member = [authed, registeredOnly()] as const
  const NOT_FOUND = { error: 'unknown channel' }

  // follows: what one follows and in which channels it is.
  app.get('/me/channels', ...member, (c) => c.json(store.channels(c.get('coreUser').id), 200, { 'cache-control': 'private, no-store' }))

  app.post('/me/channels', ...member, jsonWrite, async (c) => {
    const name = (await readJsonBody(c))?.name
    if (!isString(name, 1, 1000)) return c.json({ error: 'name invalid' }, 400)
    return c.json(store.addChannel(c.get('coreUser').id, name), 201)
  })

  app.put('/me/channels/order', ...member, jsonWrite, async (c) => {
    const ids = idList((await readJsonBody(c))?.channels)
    if (!ids) return c.json({ error: 'channels invalid' }, 400)
    store.orderChannels(c.get('coreUser').id, ids)
    return c.body(null, 204)
  })

  app.put('/me/channels/links', ...member, jsonWrite, async (c) => {
    const { kind, ref, channels } = (await readJsonBody(c)) ?? {}, ids = idList(channels)
    if (!['feed', 'person', 'tag'].includes(kind as string) || !isString(ref, 1, 500) || !ids) return c.json({ error: 'body invalid' }, 400)
    return store.setLinks(c.get('coreUser').id, kind as FollowKind, ref, ids) ? c.body(null, 204) : c.json({ error: 'you do not follow that' }, 404)
  })

  app.patch('/me/channels/:id', ...member, jsonWrite, async (c) => {
    const name = (await readJsonBody(c))?.name
    if (!isString(name, 1, 1000)) return c.json({ error: 'name invalid' }, 400)
    const channel = store.renameChannel(c.get('coreUser').id, c.req.param('id') ?? '', name)
    return channel ? c.json(channel) : c.json(NOT_FOUND, 404)
  })

  app.delete('/me/channels/:id', ...member, (c) =>
    (store.deleteChannel(c.get('coreUser').id, c.req.param('id') ?? '') ? c.body(null, 204) : c.json(NOT_FOUND, 404)))

  // Many feeds at once, into the channel or out of it: 'feeds' are the ids of what one subscribes to.
  app.post('/me/channels/:id/feeds', ...member, jsonWrite, async (c) => {
    const { add, remove } = (await readJsonBody(c)) ?? {}, ids = idList(add ?? remove)
    if (!ids || (add !== undefined && remove !== undefined)) return c.json({ error: 'add or remove invalid' }, 400)
    const moved = store.sortFeeds(c.get('coreUser').id, c.req.param('id') ?? '', ids, add !== undefined)
    return moved === null ? c.json(NOT_FOUND, 404) : c.json({ moved })
  })

  // Its OPML feed: an address, or another one.
  app.post('/me/channels/:id/opml', ...member, (c) =>
    (store.newAddress(c.get('coreUser').id, c.req.param('id') ?? '') ? c.body(null, 204) : c.json(NOT_FOUND, 404)))
  // On the member's profile or not.
  app.put('/me/channels/:id/opml', ...member, jsonWrite, async (c) => {
    const isPublic = (await readJsonBody(c))?.isPublic
    if (typeof isPublic !== 'boolean') return c.json({ error: 'isPublic invalid' }, 400)
    return store.setPublic(c.get('coreUser').id, c.req.param('id') ?? '', isPublic) ? c.body(null, 204) : c.json(NOT_FOUND, 404)
  })

  // Some posts, or all of a channel up to what the page had: `asOf` exactly as the timeline gave it, as times are compared as text.
  app.post('/me/read', ...member, jsonWrite, async (c) => {
    const { ids, channel, asOf } = (await readJsonBody(c)) ?? {}, me = c.get('coreUser').id
    if (ids !== undefined) {
      const list = idList(ids)
      if (!list) return c.json({ error: 'ids invalid' }, 400)
      store.markRead(me, list)
      return c.body(null, 204)
    }
    if (!isString(channel, 1, 64)) return c.json({ error: 'channel invalid' }, 400)
    if (!isString(asOf, 24, 24) || normalizeUtc(asOf) !== asOf || asOf > new Date().toISOString()) return c.json({ error: 'asOf invalid' }, 400)
    if (channel !== ALL && !store.hasChannel(me, channel)) return c.json(NOT_FOUND, 404)
    store.markAllRead(me, channel, asOf)
    return c.body(null, 204)
  })
}
