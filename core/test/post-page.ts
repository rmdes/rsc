// What another site reads on web's /post/:id: the page's structure, without its looks. Core's
// tests cannot render Svelte. web's thread.render.test.ts reads this and the real page with
// the same parser, so the two cannot drift apart.
import { renderPostHtml } from '@rsc/render/src/render.ts'
import { ACT_CLASS } from '../src/logical/acts.ts'
import type { ThreadReply, TimelineEntry } from '../../web/src/lib/types.ts'

export interface PostPage { postId: string; rootId: string; thread: TimelineEntry[]; replies: ThreadReply[]; webmentionEndpoint: string | null; goes?: { url: string }[] }

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

export function postPage({ postId, rootId, thread, replies, webmentionEndpoint, goes = [] }: PostPage): string {
  // Members' answers hang under the response they answer.
  const parents = new Map(replies.flatMap((r) => r.answers.map((id) => [id, r.id])))
  const parentOf = (e: TimelineEntry) => parents.get(e.id) ?? e.inReplyToPostId

  // In order of time, as ReplyTree.svelte.
  const under = (id: string, below: boolean): string => `<ul class="replies">${[
    ...thread.filter((e) => parentOf(e) === id).map((e) => ({ at: e.publishedAt, html: () => entry(e, below) })), ...replies.filter((r) => r.postId === id).map((r) => ({ at: r.publishedAt, html: () => response(r, below) })),
  ].sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0)).map((k) => k.html()).join('')}</ul>`

  // PageCard.svelte: the web page the post answers.
  const card = (url: string, c: TimelineEntry['pageCard']): string => {
    const { name, url: home } = c?.author ?? {}
    return `<div class="u-in-reply-to h-cite"><span class="label">In reply to</span>
      ${name ? `<span class="p-author h-card">${c?.authorPhoto ? `<img class="u-photo" src="/page-card/${c.id}/author.jpg" alt="">` : ''}
        <strong class="p-name">${esc(name)}</strong>${home ? `<a class="u-url" href="${esc(home)}" hidden>${esc(name)}</a>` : ''}</span>` : ''}
      <a class="u-url ${c && !c.title && c.summary ? 'p-content' : 'p-name'}" href="${esc(url)}">${esc(c?.title ?? c?.summary ?? url.replace('https://', ''))}</a></div>`
  }

  function entry(e: TimelineEntry, below: boolean): string {
    if (e.placeholder) return `<li class="post placeholder"><p>Post unavailable</p>${under(e.id, below)}</li>`
    const viewed = e.id === postId
    const mf = (names: string, on = viewed || below): string => (on ? names : '')
    const by = e.publisherId ? { href: `/p/${e.publisherId}`, name: e.author.displayName } : e.author.handle ? { href: `/u/${e.author.handle}`, name: `@${e.author.handle}` } : null
    const answers = !viewed || !e.replyAddress ? ''
      : e.source === 'local' && !e.inReplyToPostId ? card(e.replyAddress, e.pageCard)
      : `<a class="u-in-reply-to" href="${esc(e.replyAddress)}" hidden>in reply to</a>`
    return `<li class="post ${viewed ? 'h-entry' : mf('u-comment h-cite')}">
      <div class="byline">
        <span class="byline-author ${mf('p-author h-card')}"><span class="avatar" aria-hidden="true">x</span> <strong class="${mf('p-name')}">${esc(e.author.displayName)}</strong>
          ${by ? `<a class="handle ${mf('u-url')}" href="${esc(by.href)}">${esc(by.name)}</a>` : ''}</span>
        <a class="permalink ${mf('u-url')}" href="/post/${e.id}"><time class="${mf('dt-published')}" datetime="${e.publishedAt}">now</time></a>
        ${e.editedAt ? `<a class="edited" href="/post/${e.id}/history"><time class="${mf('dt-updated', viewed)}" datetime="${e.editedAt}">edited</time></a>` : ''}
      </div>
      ${e.title ? `<h2 class="title ${mf('p-name', viewed)}">${esc(e.title)}</h2>` : ''}
      ${answers}
      ${viewed && e.act?.url ? `<div class="${ACT_CLASS[e.act.does]} h-cite"><a class="u-url p-name" href="${esc(e.act.url)}" hidden>${esc(e.act.item?.text ?? e.act.url)}</a></div>` : ''}
      <div class="body ${mf('e-content')}">${e.contentHtml ?? renderPostHtml(e)}</div>
      ${viewed && e.act?.answer ? `<data class="p-rsvp" value="${e.act.answer}" hidden></data>` : ''}
      ${viewed ? goes.map((g) => `<a href="${esc(g.url)}">x</a>`).join('') : '' /* Going.svelte */}
      ${under(e.id, viewed || below)}
    </li>`
  }

  const response = (r: ThreadReply, below: boolean): string => {
    const mf = (names: string): string => (below ? names : '')
    return `<li class="post remote ${mf('u-comment h-cite')}">
      <span class="byline-author ${mf('p-author h-card')}"><strong>${r.authorUrl ? `<a class="${mf('p-name u-url')}" href="${esc(r.authorUrl)}">${esc(r.authorName)}</a>` : `<span class="${mf('p-name')}">${esc(r.authorName)}</span>`}</strong></span>
      <time class="${mf('dt-published')}" datetime="${r.publishedAt}">now</time>
      <div class="body ${mf('e-content')}">${r.contentHtml ?? renderPostHtml({ content: r.content, source: 'remote' })}</div>
      <a class="source ${mf('u-url')}" href="${esc(r.page)}">source</a>
      ${under(r.id, below)}
    </li>`
  }

  const root = thread.find((e) => e.id === rootId)
  return `<!doctype html><html lang="en"><head><title>Conversation</title>
    ${webmentionEndpoint ? `<link rel="webmention" href="${esc(webmentionEndpoint)}" />` : ''}</head>
    <body><h1>Conversation</h1><ul class="timeline">${root ? entry(root, false) : ''}</ul></body></html>`
}
