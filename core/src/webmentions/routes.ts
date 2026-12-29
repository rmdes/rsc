// POST /webmention: anyone may write here. No session is read; the page is fetched later.
import type { Context, Hono } from 'hono'
import { formLimit } from '../api/app.ts'
import { fixedWindow } from '../fixed-window.ts'
import { clientKey, countingHost, siteOf, webUrl } from './rules.ts'
import type { WebmentionStore } from './store.ts'

export interface WebmentionRouteDeps { store: WebmentionStore; publicUrl: string | null; wake: () => void }

const HOUR_MS = 3_600_000
const PER_CLIENT = 120
const PER_CLIENT_AND_SITE = 60

const badAddress = (name: string): string => `${name} must be an http(s) address without a password, at most 2,048 characters`

// A person with a browser gets the sentence itself.
function say(c: Context, status: 202 | 400 | 404 | 429 | 503, sentence: string): Response {
  if (c.req.header('accept')?.includes('text/html')) return c.text(sentence, status)
  return c.json(status === 202 ? { ok: true } : { error: sentence }, status)
}

export function mountWebmentionRoutes(app: Hono, { store, publicUrl, wake }: WebmentionRouteDeps): void {
  const clients = fixedWindow(HOUR_MS, PER_CLIENT)
  const sites = fixedWindow(HOUR_MS, PER_CLIENT_AND_SITE)

  app.post('/webmention', formLimit, async (c) => {
    if (publicUrl === null) return say(c, 404, 'not found')
    // Never no allowance: web's /api/v1 proxy reaches this path too and names no client.
    const client = clientKey(c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? '')
    const tooMany = (): Response => say(c, 429, 'Too many webmentions from you. Try again in an hour.')
    if (!clients.take(client)) return tooMany()

    const form = await c.req.parseBody().catch((): Record<string, unknown> => ({}))
    const source = webUrl(form.source)
    if (!source) return say(c, 400, badAddress('source'))
    const target = webUrl(form.target)
    if (!target) return say(c, 400, badAddress('target'))
    if (source.href === target.href) return say(c, 400, 'source and target are the same page')
    if (siteOf(source.href) === siteOf(publicUrl)) return say(c, 400, 'source is on this site')
    if (!sites.take(`${client} ${countingHost(siteOf(source.href))}`)) return tooMany()

    target.search = ''
    const posts = new URL(`${publicUrl}/post/`).href
    const postId = target.href.startsWith(posts) ? target.href.slice(posts.length) : ''
    if (!postId || postId.includes('/')) return say(c, 400, 'target is not a post on this site')
    const post = store.acceptingPost(postId)
    if (!post) return say(c, 400, 'that post does not take webmentions')
    // A page that already answered may still tell us it is gone.
    if (post.mode === 'off' && !store.hasResponse(postId, source.href)) return say(c, 400, 'webmentions are off for that post')

    const thanks = 'Thank you. Your page will be read shortly.'
    // A blocked site hears the same, so that it does not learn it is blocked.
    if (store.blocksSite(post.ownerId, siteOf(source.href))) return say(c, 202, thanks)
    if (store.queueRead({ postId, source: source.href, now: new Date().toISOString() }) === 'full') {
      return say(c, 503, 'Too many pages wait to be read. Try again later.')
    }
    wake()
    return say(c, 202, thanks)
  })
}
