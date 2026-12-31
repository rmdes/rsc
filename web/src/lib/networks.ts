// Copies of posts on other networks (core/src/networks): what web knows of them, and the words.
// site: the member's own website.
export type Network = 'site' | 'mastodon' | 'bluesky'
export const NETWORK_NAMES: Record<Network, string> = { site: 'your website', mastodon: 'Mastodon', bluesky: 'Bluesky' }
// Everybody sees where a post is as well: there it is named by its address.
export const placeOf = ({ network, url }: { network: Network; url: string | null }): string => (network === 'site' ? (URL.parse(url ?? '')?.hostname.replace(/^www\./, '') ?? 'their website') : NETWORK_NAMES[network])
export const isNetwork = (v: unknown): v is Network => typeof v === 'string' && Object.hasOwn(NETWORK_NAMES, v)

// here: connected in this browser. elsewhere: the address, if only another browser is.
export interface Connection { network: Network; here: { address: string; ticked: boolean } | null; elsewhere: string | null }
type State = 'waiting' | 'sending' | 'sent' | 'refused' | 'unclear'
// A copy that failed, or that is left over although its post is deleted.
export interface Trouble { postId: string; network: Network; url: string | null; state: State; why: string | null; postGone: boolean; here: boolean }
// here: this one. together: it shares the connections of this one. connected: it has any.
export interface Device { id: string; name: string; here: boolean; together: boolean; connected: boolean; addedAt: string; usedAt: string }
// acts: whether likes, reposts and bookmarks go to the own website too; null: not chosen yet. knownSite: the website
// the member logs in with, or that is verified on the profile.
export interface Connections { available: boolean; networks: Connection[]; acts?: boolean | null; knownSite?: string | null; devices?: Device[]; open: (Trouble & { text: string | null })[] }
// For the author of the post. edit: what a change of the post now does to the copy.
export interface OwnCopy { network: Network; state: State; why: string | null; url: string | null; here: boolean; edit: 'follows' | 'no' | 'not-connected' }
export interface LeftCopy { network: Network; url: string | null; state: State }
// What the boxes below an editor need.
export interface CopyChoice { form: string; member: string; networks: { network: Network; ticked: boolean; address: string }[]; acts: boolean | null }

export const named = (list: { network: Network }[]): string => list.map((c) => NETWORK_NAMES[c.network]).join(', ').replace(/, ([^,]*)$/, ' and $1')
// An account whose name Bluesky could not confirm has only its id.
export const accountName = (address: string, network?: Network): string => (network === 'site' || address.startsWith('did:') ? address : `@${address}`)

const TRY_LATER = 'That did not work. Try again later.'
const SITE_PROBLEMS: Record<string, string> = {
	address: 'Enter the address of your website, for example ann.example.',
	unreachable: 'Your website could not be reached. Try again later.',
	'no-login': 'RSC found no login on that website (IndieAuth, with its indieauth-metadata). Without one it cannot ask you.',
	'no-micropub': 'That website does not say that it takes posts from other apps (Micropub).',
	refused: 'RSC got no permission from your website. Nothing has changed.',
	'no-create': 'Your website did not allow RSC to write posts. Connect again and allow it.',
	'other-account': 'You are connected to another website. Disconnect it first.'
}
export function connectProblem(network: Network, code: string): string {
	const name = NETWORK_NAMES[network]
	if (network === 'site' && Object.hasOwn(SITE_PROBLEMS, code)) return SITE_PROBLEMS[code]
	const texts: Record<string, string> = {
		address: network === 'mastodon' ? 'Enter the address of your server, for example mastodon.social.' : 'RSC found no account with that handle. Enter all of it, for example ann.bsky.social.',
		unreachable: `${network === 'mastodon' ? 'Your server' : name} could not be reached. Try again later.`,
		'no-mastodon': 'RSC found no Mastodon server at that address.',
		'too-many': 'Too many tries. Wait an hour.',
		expired: 'That took too long, or it was started in another browser. Try again.',
		refused: `RSC got no permission from ${name}. Nothing has changed.`,
		'other-account': `You are connected to another ${name} account. Disconnect it first.`
	}
	return Object.hasOwn(texts, code) ? texts[code] : TRY_LATER
}

export function copyRefused(network: Network, code: string, status: number | undefined): string {
	const name = NETWORK_NAMES[network]
	const texts: Record<string, string> = {
		'not-connected': `This browser is not connected to that ${name} account. Connect it first.`,
		'nothing-to-do': 'There was nothing left to do.',
		'still-there': `The copy on ${name} could not be deleted. Try again later, or delete it there yourself.`,
		'unknown copy': 'That copy is no longer on the list.'
	}
	// Only the limit of changes in an hour answers with a sentence.
	return Object.hasOwn(texts, code) ? texts[code] : status === 429 ? code : TRY_LATER
}

// Two of core's reasons are no sentences (store.ts, worker.ts).
const WHY: Record<string, string> = { disconnected: 'You disconnected the account.', 'this site was restarted': 'The site was restarted before the copy went out.' }

export function troubleText({ network, state, why, postGone }: Pick<Trouble, 'network' | 'state' | 'why' | 'postGone'>): string {
	const name = NETWORK_NAMES[network]
	if (postGone) return state === 'sent' ? `Your post is deleted, but its copy on ${name} is not.` : `Your post is deleted. There may still be a copy on ${name}. RSC does not know its address, so look for it there.`
	const said = why === null ? '' : ` ${WHY[why] ?? why}`
	return state === 'unclear' ? `RSC does not know whether this reached ${name}.${said}` : `Not posted to ${name}.${said}`
}

// A copy that is there, but not as the post is now.
export const missedChange = ({ network, state, why }: Pick<OwnCopy, 'network' | 'state' | 'why'>): string | null =>
	state === 'sent' && why !== null ? `The copy on ${NETWORK_NAMES[network]} does not have your last change. ${why}` : null

export function editNote({ network, state, edit }: OwnCopy): string {
	const name = NETWORK_NAMES[network]
	if (state === 'waiting' || state === 'sending') return `The copy on ${name} is on its way and takes this change.`
	if (state === 'refused') return `There is no copy on ${name}, and this change makes none.`
	if (state === 'unclear') return `RSC does not know whether there is a copy on ${name}. This change does not go there.`
	if (edit === 'not-connected') return `The copy on ${name} stays as it is: this browser is not connected to that account.`
	if (edit === 'no') return `The copy on ${name} can no longer be changed. It links to this post, where your new text will be.`
	return network !== 'bluesky' ? `The copy on ${name} changes too.` : `The text of the copy on ${name} changes too, once, if you save within five minutes of posting. Its pictures stay.`
}

// What came back to the copies. Every word and address is a stranger's: text only, links through isWeb.
export interface ThereAnswer { key: string; network: Network; parentKey: string | null; name: string; handle: string; profile: string; text: string; url: string; publishedAt: string }
export interface ThereLine { network: Network; kind: 'like' | 'share'; count: number; people: { key: string; name: string; profile: string }[] }
export interface FromThere { lines: ThereLine[]; answers: ThereAnswer[] }
// The answer from there that a post of ours replies to.
export interface AnsweredThere { network: Network; name: string; url: string }

// In the lists of the member and of the admin.
export type ListedState = 'shown' | 'waiting' | 'removed'
export interface Listed extends Omit<ThereAnswer, 'parentKey' | 'text' | 'url'> { text: string | null; url: string | null; kind: 'answer' | 'like' | 'share'; postId: string; postText: string; byAdmin: boolean }
export type ListedForAdmin = Listed & { state: ListedState; owner: string }
export interface BlockedThere { id: number; network: Network; person: string; name: string; createdAt: string }
export type AnswersMode = 'show' | 'hold' | 'off'
export interface MemberAnswers { mode: AnswersMode; waiting: Listed[]; shown: Listed[]; removed: Listed[]; blocked: BlockedThere[] }
// What came of a button there; the shape Said.svelte shows.
export interface ThereSaid { at: 'list'; done?: string; error?: string }

export type Verb = 'show' | 'remove' | 'block'
// Only what can work: whoever removed something is the one who can show it again.
export function verbsFor(state: ListedState, byAdmin: boolean, admin: boolean): Verb[] {
	if (state === 'removed') return [...(byAdmin === admin ? ['show' as const] : []), ...(admin ? ['block' as const] : [])]
	return [...(state === 'waiting' && !admin ? ['show' as const] : []), 'remove', 'block']
}

// In reading order, each with how deep it stands. An answer whose parent is not here stands at the top.
export function inOrder(answers: ThereAnswer[]): { answer: ThereAnswer; level: number; parent: ThereAnswer | null }[] {
	const byKey = new Map(answers.map((a) => [a.key, a]))
	const out: ReturnType<typeof inOrder> = []
	const add = (list: ThereAnswer[], level: number, parent: ThereAnswer | null) => {
		for (const answer of list) {
			out.push({ answer, level, parent })
			add(answers.filter((a) => a.parentKey === answer.key), level + 1, answer)
		}
	}
	add(answers.filter((a) => a.parentKey === null || !byKey.has(a.parentKey)), 0, null)
	return out
}

export function answerRefused(code: string): string {
	const texts: Record<string, string> = {
		'unknown answer': 'That is no longer there.',
		'unknown block': 'That block is already gone.',
		'by-admin': 'An administrator removed this, so you cannot show it again.',
		'by-member': 'The member removed this, so it stays away.',
		blocked: 'This person is blocked. Lift the block first.'
	}
	return Object.hasOwn(texts, code) ? texts[code] : TRY_LATER
}
