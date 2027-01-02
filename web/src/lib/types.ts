import type { EventInfo, Rsvp } from './events'
import type { EnclosureDto } from './logical-types.ts'
import type { Numbers } from './acts.ts'
import type { AnsweredThere, Network } from './networks.ts'
export interface TimelineEntry {
	id: string
	title: string | null
	content: string
	contentMarkdown?: string | null
	contentHtml?: string
	url: string | null
	publishedAt: string
	source: 'local' | 'remote'
	author: { id: string; handle: string; displayName: string; kind: 'local' | 'remote'; feedUrl?: string | null; avatar?: string | null; person?: Person | null; logo?: string | null } // avatar: the picture's version, null without one. person: somebody of another site, null for a feed. logo: a feed's
	numbers?: Numbers | null // at the buttons below it; null: nothing can be done with it
	postKind?: PostKind // core decides it, in one place
	act?: Act | null
	inReplyTo?: string | null
	inReplyToPostId?: string | null
	// The parent's own address or guid, also when the parent is known here.
	inReplyToRef?: string | null
	// The address it answers, http(s), as the webmention names it.
	replyAddress?: string | null
	// What RSC read there, when that is a page elsewhere and not a post.
	pageCard?: PageCardInfo | null
	// What RSC read on the page it points to.
	linkCard?: LinkCardInfo | null
	tags?: { name: string; inText: boolean }[]
	unread?: true // the reader has not read it; said only in what they follow
	byTag?: string // the reader follows this tag, and not the author
	event?: EventInfo | null // the post is an event
	// Where a local post is too. Missing: nowhere, or not said, as in the live stream.
	copies?: { network: Network; url: string }[]
	answersThere?: AnsweredThere | null
	answers?: (Answered & { start: Start | null }) | null // whom it answers: said in lists, and of the post a page is of
	threadRootId?: string | null
	replyCount?: number
	editedAt?: string | null
	// Set for a navigable remote publisher, so bylines link /p/:id instead of /u (which stays local-account only).
	publisherId?: string
	// The server-computed tab membership (spec §3.4) — the live lens (keepEvent)
	// keys off this alone; a followed remote publisher carries no local user id
	// to key off instead. Required in practice (the wire validator rejects any
	// envelope missing it); optional here only because placeholder thread nodes
	// (placeholderToEntry) never render through a lens.
	classification?: { personal: boolean; federated: boolean }
	sameAs?: string // the post here that this one from its author's own site is the copy of
	// Thread reads only: an unavailable/tombstoned ancestor, carried through the
	// flat tree as a neutral connective marker (D11) — id + inReplyToPostId let the
	// tree nest its reply subtree; the renderer shows a marker, never a card.
	placeholder?: boolean
	// The bounded enclosure list (audio/video/image attachments, MASTER.md "text
	// first, enclosures second"); absent on placeholder entries.
	enclosures?: EnclosureDto[]
}

// Whom a post answers (core's answered.ts). from: null for a member here. url: a path here, or an address. gone: nobody may see it. address: where the original stands.
export interface Answered { name: string; from: 'web' | 'mastodon' | 'bluesky' | null; handle: string | null; site: string | null; picture: string | null; person: boolean; text: string; url: string | null; gone: boolean; address?: string | null }
// What began the conversation, where that is something else.
export interface Start { name: string; text: string; url: string }

// Somebody of another site (core's person-of.ts). picture: an https address.
export interface Person { name: string; handle: string | null; site: string; picture: string | null; profile: string | null }

export type PostKind = 'reply' | 'repost' | 'like' | 'bookmark' | 'quote' | 'rsvp' | 'event' | 'video' | 'recording' | 'photo' | 'article' | 'note'
// What a post does with another post or page. item: that post, if RSC has it and shows it; gone: it may not be shown.
export interface Act {
	does: 'reply' | 'repost' | 'like' | 'bookmark' | 'quote' | 'rsvp'
	answer?: Rsvp | null // only of an rsvp
	url: string | null // null when gone: an address can hold the words of a title
	words: boolean // has words of its own
	gone: boolean
	item: { id: string; author: string; person: boolean; title: string | null; text: string; picture: string | null; event?: EventInfo | null } | null
}

// The page a post answers, as RSC read it (core's PageCardDto). Every word is a stranger's.
export interface PageCardInfo {
	id: string | null // null: its pictures are not at /page-card
	url: string
	site: string
	title: string | null
	summary: string | null
	author: { name: string | null; url: string | null } | null
	authorPhoto: boolean
	picture: boolean
	event?: EventInfo | null
}

// The page a post points to (core's LinkCardDto). own: the post's own page; link: the first
// link in it. picture: its version, null without one. Every word is a stranger's.
export interface LinkCardInfo {
	kind: 'own' | 'link'
	url: string
	site: string
	title: string | null
	summary: string | null
	picture: string | null
	whole?: boolean // the picture is no wide one
	event?: EventInfo | null
}

// Webmention responses beside a thread (core/src/webmentions/store.ts). Every word and
// address in them is a stranger's.
export interface ThreadReply {
	id: string
	postId: string
	page: string
	site: string
	authorName: string
	authorUrl: string | null
	content: string
	contentHtml?: string
	publishedAt: string
	picture: string | null
	network: 'mastodon' | 'bluesky' | null // where it is from, if a bridge sent it
	answer?: Rsvp // it also says whether they go
	answers: string[] // ids of the members' posts that answer it; empty in For you
	handle?: string | null // on that network, where core says it
	far?: true // a connected site tells it of its own post: whoever answers does so where it stands
}
export interface ThreadResponses {
	replies: ThreadReply[]
}
// Who did what with a post (core/src/logical/numbers.ts). from: where somebody is; null: a member here. url: their page, or what they wrote.
export const ROW_KINDS = ['like', 'repost', 'quote', 'bookmark', 'mention'] as const
export interface Somebody { name: string; from: 'web' | 'mastodon' | 'bluesky' | null; handle: string | null; site: string | null; url: string | null; picture: string | null }
export interface Row { kind: (typeof ROW_KINDS)[number]; count: number; people: Somebody[] }
// All who did the same with one post, a line in For you (core's for-you-routes.ts). newest: the name of who came last. count: can be more than people.
export const LINE_KINDS = ['like', 'repost', 'bookmark', 'rsvp'] as const
export interface Acts { does: (typeof LINE_KINDS)[number]; newest: string; count: number; people: Somebody[]; said?: { yes: number; maybe: number; no: number } }

// v2 source-registry DTOs, mirroring core's `core/src/domain/types.ts`.
// Ordinary core routes never carry governance, operation, provenance or
// retention state — so neither do these.
export interface OwnerSourceFollow {
	sourceId: string
	url: string
	attributionMode: 'single_publisher' | 'aggregate'
	subscriptionState: 'active' | 'pending' | 'pending_review'
	availability: 'available' | 'awaiting_review' | 'unavailable'
	name?: string // what the feed calls itself
	logo?: string
	isPerson?: true // a member of a connected site
	problem?: SourceProblem
}
// Why a feed brings nothing. The words for a reason are in feed-reasons.ts.
export interface SourceProblem { reason: string | null; status: number | null; lastReadAt: string | null }
// What core found at an address that is not simply a feed.
export interface FeedChoice {
	url: string
	format: 'rss' | 'atom' | 'json' | 'hfeed' | null
	title: string | null
	posts: number
	newestAt: string | null
	comments: boolean
	samePosts: boolean
	picked: boolean
	reason: string | null // why it cannot be ticked
	status: number | null
}
export interface FeedAnswer { reason: string | null; status: number | null; canForce: boolean; choices: FeedChoice[]; more: boolean }
export interface PublicLocalFollow {
	kind: 'local'
	id: string
	handle: string
	displayName: string
	avatar?: string
}
export interface PublicSourceFollow {
	kind: 'source'
	sourceId: string
	url: string
	displayName: string
	logo?: string
	isPerson?: true
}
export type PublicFollowingEntry = PublicLocalFollow | PublicSourceFollow
export interface OwnerFollowingView {
	localFollows: PublicLocalFollow[]
	sourceSubscriptions: OwnerSourceFollow[]
}

// One row shape for the v2 following list. `pending` is the only status that
// reaches the page, and only the owner's own projection can carry it — the
// public projection core serves visitors is active-only.
export type FollowRow =
	| { kind: 'local'; id: string; handle: string; displayName: string; avatar?: string }
	| { kind: 'source'; sourceId: string; url: string; label: string; logo?: string; pending: boolean; commandId: string; problem?: SourceProblem }

// How the instance presents itself: titles, link previews, cards.
export interface Site {
	name: string
	description: string
	imageUrl: string | null
}

// What a page says about itself outside RSC. Anything left out falls back to the
// site's own values; `canonical` left out means this page's own address.
export interface PageMeta {
	title: string
	ogTitle?: string
	description?: string
	type?: 'article' | 'profile'
	image?: string // path on this site
	alt?: string
	canonical?: string
	noindex?: true
}

// What a member says about themselves (core/src/domain/profile.ts); '' and [] mean empty.
export interface OwnProfile {
	bio: string
	role: string
	pronouns: string
	place: string
	links: { url: string; verified: boolean }[]
	avatar: string | null
}
// pictureUrl: left out keeps the present picture, null removes it, '' is refused.
export interface ProfileInput {
	bio: string
	role: string
	pronouns: string
	place: string
	links: string[]
	pictureUrl?: string | null
}
// Someone in the list behind `@`; `insert` is what picking them writes.
export interface NamedPerson {
	handle: string
	displayName: string
	avatar: string | null
	site: string | null // null: here
	insert: string
}
// What an import found; '' and null mean the page did not say.
export interface ProfileDraft {
	name: string
	bio: string
	role: string
	pronouns: string
	place: string
	links: string[]
	pictureUrl: string | null
	picturePreview: string | null // a data: URI core made
}

// What a member may add to a post. Null for guests, and where pictures are off.
export interface PictureLimits { perPost: number; maxMb: number }
