// Copies of posts on other networks (core/src/networks): what web knows of them, and the words.
export type Network = 'mastodon' | 'bluesky'
export const NETWORK_NAMES: Record<Network, string> = { mastodon: 'Mastodon', bluesky: 'Bluesky' }
export const isNetwork = (v: unknown): v is Network => typeof v === 'string' && Object.hasOwn(NETWORK_NAMES, v)

// here: connected in this browser. elsewhere: the address, if only another browser is.
export interface Connection { network: Network; here: { address: string; ticked: boolean } | null; elsewhere: string | null }
type State = 'waiting' | 'sending' | 'sent' | 'refused' | 'unclear'
// A copy that failed, or that is left over although its post is deleted.
export interface Trouble { postId: string; network: Network; url: string | null; state: State; why: string | null; postGone: boolean; here: boolean }
export interface Connections { available: boolean; networks: Connection[]; open: (Trouble & { text: string | null })[] }
// For the author of the post. edit: what a change of the post now does to the copy.
export interface OwnCopy { network: Network; state: State; why: string | null; url: string | null; here: boolean; edit: 'follows' | 'no' | 'not-connected' }
export interface LeftCopy { network: Network; url: string | null; state: State }
// What the boxes below an editor need.
export interface CopyChoice { form: string; member: string; networks: { network: Network; ticked: boolean }[] }

export const named = (list: { network: Network }[]): string => list.map((c) => NETWORK_NAMES[c.network]).join(' and ')
// An account whose name Bluesky could not confirm has only its id.
export const accountName = (address: string): string => (address.startsWith('did:') ? address : `@${address}`)

const TRY_LATER = 'That did not work. Try again later.'
export function connectProblem(network: Network, code: string): string {
	const name = NETWORK_NAMES[network]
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
	return network === 'mastodon' ? `The copy on ${name} changes too.` : `The text of the copy on ${name} changes too, once, if you save within five minutes of posting. Its pictures stay.`
}
