# Copies on Mastodon and Bluesky: plan

**Goal:** what `docs/superpowers/specs/2026-12-30-other-networks-design.md` (rev 2, approved) says, nothing more.
**Order:** part 1 sends copies (tasks 1 to 8) and is released alone. Part 2 brings the answers back (tasks 9 to 12).
Tasks 1 to 4 share only `types.ts` and can be done at the same time.

## Rules for every task

- The spec decides. What it does not say and is not needed to make it work is not built: no extra option, limit, column or
  message. A doubt goes to the controller, not into the code.
- Read `CLAUDE.md`, and the `hono` skill for routes; for UI `design-system/rsc/MASTER.md`. Follow the style of the files beside yours.
- Core runs with type stripping: no parameter properties. `npx tsc --noEmit` must be clean: vitest does not see type errors.
- No package other than `@atproto/oauth-client-node`.
- Nothing opened (cookie, access key, DPoP key, code) reaches a log, an error that leaves `core/src/networks/`, or the database.
- Comments say why, in plain English, short. No history.
- A test for each rule, failing first. Fake servers through `fetchFn` and `lookupFn`; never the real networks.

## Shared types (`core/src/networks/types.ts`, written before the tasks begin)

```ts
export type Network = 'mastodon' | 'bluesky'
// One connection in one browser. `server`: origin of the Mastodon server, or of the Bluesky PDS.
export interface Link { memberId: string; network: Network; browser: string; accountId: string; address: string; server: string; limit: number; ticked: boolean }
// What is sealed. mastodon: { token, clientId, clientSecret }; bluesky: the package's session.
export type Sealed = Record<string, unknown>
// The connection while it is open: `save` seals again when the network gave new keys, `over` deletes the row.
export interface Session { link: Link; keys: Sealed; save(keys: Sealed): void; over(): void }
export interface CopyPicture { jpeg: Buffer; alt: string }
export interface CopyCard { url: string; title: string; description: string; picture: Buffer | null }
export interface Outgoing {
  key: string            // the same for each attempt: the RSC post's id
  createdAt: string      // of the RSC post
  url: string            // of the RSC post
  html: string           // rendered, safe
  answers: string | null // address of the page it answers, put first when no real reply is possible
  replyTo: string | null // address there of the post it is to be a real reply to
  pictures: CopyPicture[] // at most 4
  card: CopyCard | null  // only used by Bluesky
}
export interface Sent { remoteId: string; url: string } // remoteId: status id, or at:// address
// refused: for good. later: surely not done, try again. unclear: it may have been done.
export type Outcome<T> = { ok: T } | { refused: string } | { later: string } | { unclear: string }
export interface NetworkClient {
  send(s: Session, post: Outgoing): Promise<Outcome<Sent>>
  edit(s: Session, sent: Sent, post: Outgoing): Promise<Outcome<Sent>>
  remove(s: Session, sent: Sent): Promise<Outcome<null>> // already gone is ok
  signOut(s: Session): Promise<void> // best effort, never throws
}
```

The words in `refused`, `later` and `unclear` are for the member: short, plain, ours, never the network's own text.

## Part 1

**Task 1. Keys and tables.** `keys.ts`, `store.ts`, migration 41, tests `networks-keys`, `networks-store`.
- `keys.ts`: `isUnlock(v)`, `browserOf(unlock, memberId)`, `seal(unlock, {memberId, network}, Sealed): Buffer`, `open(...): Sealed | null`
  (AES-256-GCM, HKDF-SHA256, fresh 12-byte nonce, null for a wrong cookie, member, network or a changed byte).
- Tables `network_links` (primary key member, network, browser; goes with the member) and `post_copies` (post id without a foreign key, network,
  member, the form's id, account, server, state, why, remote id, url, sent_at, edited, reply_to, answers; primary key post and network; unique form and
  network; goes with the member). States as in spec §4.
- `NetworkStore`: links (`put` refuses another account than the one connected, `mine(memberId, browser)`, `elsewhere`, `openSession(...)`, `drop`, `tick`), copies
  (`begin`, `claim` in one conditional UPDATE, `settle`, `of(postIds)` for everybody: only `sent`, `openOnes(memberId)`: what failed or is left over,
  `forget`), `restart()` (spec §4). Only visible registered members (`personVisibleSql`).

**Task 2. The text.** `text.ts`, test `networks-text`. Pure, no network.
- `copyText(html, 'mastodon' | 'bluesky', { url, limit, linkBack, answers }): { text, links: { byteStart, byteEnd, uri }[], tags: { byteStart, byteEnd, tag }[] }`, spec §3
  in full. One walk over parse5's tree, linear in the length. Cut at a word, never inside a link, a grapheme or an address; facets that fall
  off are dropped. Mastodon length: a link is 23.
- `firstLink(html, publicUrl)`: reuse `linksIn` or `firstLink` of `link-cards/pick.ts`.

**Task 3. Mastodon.** `mastodon.ts`, `request.ts` (the one guarded request: https, `checkFetchHop`, `redirect: 'manual'`, 10 s, size cap), test `networks-mastodon`.
- Login: `begin(server, redirectUri)` → register app, read `/api/v2/instance`, build the address (state, PKCE via `pkce()`), `finish(pending, code)` → account and keys.
- `NetworkClient`: statuses with `visibility: public`, `Idempotency-Key`, media with waiting for 202, lookup for replies, edit with pictures, delete.
- Which answers are `later`, `unclear`, `refused`: spec §4. 401 → `session.over()`.

**Task 4. Bluesky.** `bluesky.ts`, test `networks-bluesky`. Adds the package to `core/package.json`.
- A client of the package for each use, with a `safeFetch` of ours and a store bound to one row and a lock for each row; pending logins in memory.
- `clientMetadata()` with the public key inside. `begin(handle, state)`, `finish(params)`.
- `NetworkClient` through `session.fetchHandler`: `createRecord` with the id made from time and post, look after an unclear answer, `putRecord` within five
  minutes and once, `deleteRecord`, `uploadBlob`. Public lookups at `public.api.bsky.app` for replies. No error of the package leaves the file.

**Task 5. The worker.** `worker.ts`, `out.ts` (builds an `Outgoing` from a post), changes to `link-cards/worker.ts`, `cards/draw.ts`, `server.ts`, tests `networks-worker`.
- `sendCopies(postId, sessions)`, `editCopies`, `removeCopies` (waits at most 10 s, answers what is left), `tryAgain`. Retries after 1, 5, 15 minutes, in memory.
- The checks before and after each request that the post still exists and is unchanged. Restart. Start and stop.

**Task 6. Routes in core.** `routes.ts`, changes to `api/app.ts` (`POST/PATCH/DELETE /posts`), tests `networks-routes`.
- `/me/networks` (state for the settings and the ticks), `/me/networks/:network/start`, `/finish`, `DELETE /me/networks/:network`, `/me/copies/:postId/:network` (`again`, `delete`, `forget`).
- The unlocking key comes only in the header `x-rsc-unlock`. `POST /posts` takes `copies: { to, form, member }`; copies begin only in the published branch of the
  session's route. Limits as in the spec. `/bluesky-client.json` content.

**Task 7. Web.** `lib/server/unlock.ts`, `/settings/networks` with its tab, `/connect/mastodon/[server]`, `/connect/bluesky`, `/bluesky-client.json`, `lib/CopyTicks.svelte`,
`lib/CopiesLine.svelte`, the edit page, Remove, tests. Everything works without JavaScript.

**Task 8. Guide, whole-branch review, try with real accounts, release.** `docs/guide/using.md`, `operate.md`, `admin.md`; `CLAUDE.md`: one invariant about the keys.

## Part 2

**Task 9. Fetching answers.** Migration 42: `network_answers`, `network_blocks`, `network_modes`, `network_replies`. `answers.ts` (both networks, pure reading), the turn in `worker.ts`. Spec §6.
**Task 10. Moderation and reading in core.** Spec §7, the part of the thread answer that carries them. Answers in For you (`FOR_YOU_SQL`).
**Task 11. Web.** The part "From Mastodon and Bluesky" on the post, Remove, Block, Reply, the lists in Other networks, `/admin/networks`.
**Task 12. Guide, review, try, release.**
