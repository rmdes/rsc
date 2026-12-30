# RSC on the IndieWeb — overall design

**Status:** rev 2, approved by the operator 2026-12-29; pieces 1-4, 6 and 9 built · **Date:** 2026-12-29
**Detailed spec for pieces 1–3:** `2026-12-29-webmentions-design.md` · **piece 4:** `2026-12-30-reply-to-any-page-design.md`
**Replaces:** the "IndieWeb layer" sketch in `../ideas.md`

## Purpose

RSC reads microformats and publishes none, and speaks no IndieWeb protocol. This design
makes RSC a full part of the IndieWeb, for two kinds of member:

- **You have a website.** It stays your identity. You sign in to RSC with it, and your site
  and RSC exchange replies.
- **You have none.** Your RSC profile can become your identity. This comes later.

## Principles (operator, 2026-12-29)

1. **A reply is a reply**, whether it came by feed or by webmention. It sits in the
   conversation and members can answer it.
2. **Strangers never reach a timeline.** Nothing received by webmention enters a timeline, a
   feed or the firehose.
3. **Webmention moderation is its own thing.** Feed governance, member approval and email
   bans neither allow nor block a webmention, and the reverse. Code and looks are shared;
   rules and records are not. One exception: a post an admin hid does not come back as a
   webmention.
4. **The member decides about their own posts.** The admin can override. Members never enter
   `/admin`.
5. **Everything works without JavaScript**, as everywhere in RSC.
6. **Pages from strangers** are fetched through the address guard and read in the thread that
   can be stopped (`domain/read-page.ts`).

## Order

### Phase 1: RSC on the IndieWeb

| | Piece | Needs |
|---|---|---|
| 1 | Page markup | profiles work |
| 2 | Receive webmentions, with member and admin moderation | 1 |
| 3 | Send webmentions | 1, 2 |
| 4 | Reply to any web page | 1, 3 |
| 5 | Syndication links | 1 |
| 6 | Sign in with your domain | – |
| 7 | RSC as a login, for members without a domain (optional) | profiles work |

### Phase 2: other apps, after all of phase 1

| | Piece | Needs |
|---|---|---|
| 8 | Microsub | 2, 6 or 7 |
| 9 | Images in posts (may move earlier) | – |
| 10 | Micropub | 3, 4, 5, 9, and 6 or 7 |

Each piece gets its own spec and plan when its turn comes; 1–3 share one. The rest of this
document fixes what is known now, so that no piece blocks a later one.

## Shared with the profiles session

| Profiles session | This design |
|---|---|
| Profiles, h-cards, avatars, `/u/:handle` markup | `h-feed` on the home timeline |
| Links verified with `rel="me"` | Webmentions, in and out |
| `@mentions` between members | Mentions from other sites |
| "For you" page | Supplies the webmention responses it lists |

- On `/post/:id` only the viewed post is the main `h-entry` (sent to that session on
  2026-12-29; whoever builds the page follows the webmentions spec).
- "For you" reads responses from the tables of piece 2 and stores no copy.

## Piece 4: reply to any web page

A member gives an address and writes a reply. RSC stores the post with that address as its
"in reply to" and no parent; `posts.in_reply_to` already holds one apart from the parent.
Piece 3 sends the webmention. If the address is a post RSC already has, it becomes an
ordinary reply. RSC reads the page once and shows its title and author above the reply.

## Piece 5: syndication links

"Also posted at" addresses on a member's own post, entered by its author, shown as
`u-syndication` links. RSC records copies; it does not post to other networks.

## Piece 6: sign in with your domain

**Replaced 2026-12-30** by `2026-12-30-website-login-design.md`: RSC speaks IndieAuth itself,
without IndieLogin.

Through [IndieLogin](https://indielogin.com/developers), not a client of our own. It handles
the person's own IndieAuth server, GitHub, GitLab, Codeberg, Bluesky, email and keys, and
returns the address of their site.

- **An extra login only.** A member adds their domain in Settings by signing in to it once.
  It cannot create an account: approval, bans and admin rights rest on a verified email.
- **It is as strong as the domain.** Whoever holds the domain can sign in. Settings says so,
  and the domain can be removed there.
- **Per instance.** Each RSC site registers its `client_id` with IndieLogin. The service
  address is a setting, so an operator can run their own copy (MIT licence).
- **No promise of uptime.** Email login keeps working without it.
- Its fixed addresses should suit better-auth's `genericOAuth`. To prove first: storing `me`
  as the account, checking `iss`, and refusing sign-up. If it does not fit, a small plugin.
- Members with a domain and no login for it are pointed to
  [IndieKey](https://indiekey.id/docs).

## Piece 7: RSC as a login (optional)

`/u/:handle` becomes an IndieAuth identity: metadata, authorization and token addresses, a
consent page, and a list of apps the member can revoke. IndieKey cannot do this for us, as
it verifies only the home page of a domain.

- A handle that has served as a login is never given to anyone else. The profiles design's
  `retired_handles` has this rule for verified links; extend it.
- Decide when we get there whether it is worth building.

## Checking tokens (pieces 8 and 10)

Apps start from the member's own address and find RSC there: the member's home page links to
`/u/:handle/microsub` or `/u/:handle/micropub`. The token comes from the member's login
server, so RSC must check tokens from servers it does not run.

- The token's `me` must be a domain the member added in piece 6.
- IndieKey issues signed tokens that name their endpoint, and answers a hosted service that
  proves itself with its own published key.
- Older servers are asked at their token address. Such a token does not say which site it is
  for, so any site that receives one could use it here. Piece 8's spec decides whether RSC
  accepts them.
- A token for both protocols works at both. A member who reads on RSC and posts on their own
  site gives RSC a token that can post there. RSC never stores or forwards it.

## Piece 8: Microsub

From the [draft spec](https://indieweb.org/Microsub-spec), read in full 2026-12-29.

- A `notifications` channel is required and comes first: the shown responses of piece 2, plus
  replies from members. The four tabs are the other channels.
- `unread` is left out, which the spec allows: RSC tracks no read state.
- `paging.before` ("newer than this") must be returned whenever there are items. RSC's
  timelines only page to older ones, so this is new. RSC's `nextCursor` is Microsub's
  `after`.
- Follow and unfollow map to subscriptions. Mute, block and channel editing are refused.

## Piece 9: images in posts

RSC has no uploads. Micropub requires them, and the composer would gain them. Storage,
limits, removal with the post and moderation belong to this piece.

## Piece 10: Micropub

From the [W3C Recommendation](https://www.w3.org/TR/micropub/), read in full 2026-12-29.

- Required: creating an `h-entry` from a form, the token in a header or a form field, at
  least one scope, a file or a media address, ignoring what is not known. Also built: JSON,
  update, delete, `q=source`, `q=config`.
- **Members waiting for approval are refused.** The answer must hold the post's address, and
  a waiting post has none.
- `name` becomes a heading in the text, as local posts have no title. HTML content is
  converted to Markdown, because RSC drops raw HTML from local posts.
- `published` is ignored: a post cannot be dated back into a timeline.
- `in-reply-to` uses piece 4, `syndication` piece 5. A bare like or repost is refused.

## Not included

Likes, reposts and bookmarks made on RSC · ActivityPub · posting to other networks ·
webmentions to profile pages (belongs with mentions) · pingback · private webmentions ·
sender pictures.
