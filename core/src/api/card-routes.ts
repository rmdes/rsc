import type { Context, Hono } from 'hono'
import { cardText, nameCard, DEFAULT_SITE_NAME } from '@rsc/render/src/card-text.ts'
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import type { Cards } from '../cards/cards.ts'
import type { Service } from '../domain/service.ts'
import type { LogicalReader } from '../logical/store.ts'
import type { ProjectionViewer } from '../logical/types.ts'

// The pictures shown when a link to this instance is shared. Everything is read as an
// anonymous visitor and drawn only from what that visitor may see; nothing in the
// request reaches the picture (`?v=` only gives an edited post a new address).
export function mountCardRoutes(app: Hono, { store, service, cards }: { store: LogicalReader; service: Service; cards: Cards }): void {
  const ANON: ProjectionViewer = { localAccountId: null }
  const siteName = async (): Promise<string> => (await service.getSetting('site_name')) || DEFAULT_SITE_NAME
  const notFound = (c: Context) => c.json({ error: 'not found' }, 404)

  async function send(c: Context, spec: Parameters<Cards['get']>[0]) {
    const card = await cards.get(spec)
    if (card === 'busy') return c.json({ error: 'busy' }, 503, { 'retry-after': '30' })
    return c.body(new Uint8Array(card.jpeg), 200, {
      'content-type': 'image/jpeg',
      'cache-control': `public, max-age=${card.complete ? 86400 : 600}`,
      'x-content-type-options': 'nosniff',
    })
  }
  async function sendName(c: Context, name: string, line: string) {
    const site = await siteName()
    const card = nameCard({ name, line, siteName: site })
    return card.drawable ? send(c, { name: line, body: card.body, site, photoUrl: null }) : notFound(c)
  }

  app.get('/post/:id/card.jpg', async (c) => {
    const item = store.snapshot((tx) => tx.projectItem(c.req.param('id'), ANON))
    if (!item) return notFound(c)
    const site = await siteName()
    const author = item.selectedAuthor.displayName
    const html = renderPostHtml({ content: item.content ?? item.contentMarkdown ?? '', contentMarkdown: item.contentMarkdown, source: item.origin })
    // One that only repeats the text is not the headline, unless there is nothing else.
    const title = item.titleIsText && plaintext(html) ? null : item.title
    const t = cardText({ title, author, html, enclosures: item.enclosures, siteName: site })
    return t.drawable ? send(c, { name: author, body: t.body, site, photoUrl: t.photo }) : notFound(c)
  })

  app.get('/users/:handle/card.jpg', async (c) => {
    const user = await service.getPublicUser(c.req.param('handle').toLowerCase())
    return user && user.kind === 'local' ? sendName(c, user.displayName, `@${user.handle}`) : notFound(c)
  })

  app.get('/publishers/:id/card.jpg', async (c) => {
    const publisher = store.snapshot((tx) => tx.resolvePublisher(c.req.param('id')))
    return publisher ? sendName(c, publisher.displayName, new URL(publisher.canonicalFeedUrl).host) : notFound(c)
  })
}
