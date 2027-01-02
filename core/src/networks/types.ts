// Copies of posts on Mastodon and Bluesky (docs/superpowers/specs/2026-12-30-other-networks-design.md).
// site: the member's own website (site.ts). Only a target: nothing is read back from there.
import type { EventDto } from '../domain/event.ts'
export type Network = 'mastodon' | 'bluesky' | 'site'
// An answer that came back to a copy of the post `postId`, for everybody. parentKey: of the answer it answers, if that is shown, or the id of the post made here whose copy it answers.
export interface ThereAnswer { key: string; network: Network; parentKey: string | null; name: string; handle: string; profile: string; text: string; url: string; publishedAt: string; picture: string | null; postId: string }
export interface FromNetworks {
  lines: { network: Network; kind: 'like' | 'share'; count: number; people: { key: string; name: string; handle: string; profile: string; picture: string | null }[] }[]
  answers: ThereAnswer[]
}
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
  answers: string | null // address of the page it answers or quotes, put first when no real reply is possible
  quotes?: boolean       // it quotes that page: where its card stands, the address need not
  replyTo: string | null // address there of the post it is to be a real reply to
  pictures: CopyPicture[] // at most 4
  card: CopyCard | null  // only used by Bluesky
  site?: { title: string | null; markdown: string; about: { property: string; url: string } | null; rsvp?: string; event?: EventDto; categories: string[]; hadCategories: boolean; pictures: 'new' | 'same' } // only for the own website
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
