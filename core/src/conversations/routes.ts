// What an admin hides of the answers that came from connected sites. Under /admin/*, so for admins only.
import type { Hono } from 'hono'
import { cut } from '@rsc/render/src/card-text.ts'
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import { jsonWrite } from '../api/app.ts'
import type { ConversationStore } from './store.ts'

export function mountConversationRoutes(app: Hono, store: ConversationStore): void {
  app.get('/admin/conversations/hidden', (c) =>
    c.json({ answers: store.hiddenOnes().map(({ content, ...a }) => ({ ...a, text: cut(plaintext(renderPostHtml({ content, source: 'remote' })), 300) })) }))

  app.post('/admin/conversations/hidden', jsonWrite, async (c) => {
    const body = await c.req.json<{ address?: unknown; hidden?: unknown } | null>().catch(() => null)
    if (typeof body?.hidden !== 'boolean' || typeof body.address !== 'string' || body.address.length > 2048) return c.json({ error: 'body invalid' }, 400)
    return store.hide(body.address, body.hidden, new Date().toISOString()) ? c.json({ ok: true }) : c.json({ error: 'unknown answer' }, 404)
  })
}
