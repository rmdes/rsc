import { describe, it, expect, vi } from 'vitest';
import { render } from 'svelte/server';
import { createRawSnippet } from 'svelte';

const route = vi.hoisted(() => ({ id: '/' as string }));
const nav = vi.hoisted(() => ({ arrivals: [] as ((n: object) => void)[], goto: vi.fn() }));
const updated = vi.hoisted(() => ({ current: false }))
vi.mock('$app/state', () => ({ page: { route, url: new URL('http://web.test/'), data: {}, params: {} }, navigating: {}, updated }));
vi.mock('$app/forms', () => ({ enhance: () => ({}) }));
vi.mock('$app/env', () => ({ browser: false }));
vi.mock('$app/navigation', () => ({ goto: nav.goto, invalidateAll: vi.fn(), afterNavigate: (f: (n: object) => void) => void nav.arrivals.push(f), beforeNavigate: vi.fn() }));
const { default: Layout } = await import('./+layout.svelte');

const layout = (id: string, me: unknown = null, over: object = {}) => {
	route.id = id;
	const data = { me, accounts: [], tab: 'all', tabLabels: { local: '', all: '', following: '', federated: '' }, tabSubtitles: {}, site: { origin: 'http://web.test', name: 'web.test' }, look: { mode: 'auto', palette: 'rsc' }, appIcon: '/app-icon.png?v=1', ...over };
	return render(Layout, { props: { data, children: createRawSnippet(() => ({ render: () => '<p>page</p>' })) } as never });
};
const head = (id: string) => layout(id).head;

describe('the site-wide feed link', () => {
	it('is on every page but an author\'s, where readers would take it for the author\'s feed', () => {
		for (const id of ['/', '/post/[id]', '/u/[handle]/following']) expect(head(id)).toContain('href="/users/rss.xml"');
		expect(head('/u/[handle]')).not.toContain('/users/rss.xml');
	});
});

it('a phone finds what it needs to install RSC', () => {
	const html = head('/');
	for (const part of ['rel="manifest" href="/manifest.webmanifest"', 'rel="apple-touch-icon"', 'name="apple-mobile-web-app-title" content="web.test"']) expect(html).toContain(part);
	expect(html.match(/name="theme-color"/g)).toHaveLength(2);
});

describe('"for you" in the menu', () => {
	const member = { user: { id: 'u1', handle: 'rmdes', displayName: 'Ricardo' }, isAnonymous: false };
	const entry = (me: unknown) => /<a[^>]*href="\/for-you"[\s\S]*?<\/a>/.exec(layout('/', me).body)?.[0];

	it('is there for members, also while they wait, and for nobody else', () => {
		expect(entry({ ...member, forYouNew: 0 })).toBeTruthy();
		expect(entry({ ...member, isWaiting: true, forYouNew: 0 })).toBeTruthy();
		expect(entry(null)).toBeUndefined();
		expect(entry({ ...member, isAnonymous: true, forYouNew: null })).toBeUndefined();
	});

	it('says how many are new, in words too', () => {
		expect(entry({ ...member, forYouNew: 3 })).toMatch(/aria-label="For you, 3 new"[\s\S]*>3</);
		expect(entry({ ...member, forYouNew: 99 })).toContain('>99<');
		expect(entry({ ...member, forYouNew: 100 })).toMatch(/aria-label="For you, 99\+ new"[\s\S]*>99\+</);
	});

	it('has one number for what is new and what waits, and the words say both', () => {
		expect(entry({ ...member, forYouNew: 3, waitingResponses: 2 })).toMatch(/aria-label="For you, 3 new, 2 waiting"[\s\S]*>5</);
		expect(entry({ ...member, forYouNew: 0, waitingResponses: 2 })).toMatch(/aria-label="For you, 2 waiting"[\s\S]*>2</);
		expect(entry({ ...member, forYouNew: null, waitingResponses: 2 })).toMatch(/aria-label="For you, 2 waiting"[\s\S]*>2</);
		expect(entry({ ...member, forYouNew: 3, waitingResponses: 0 })).toMatch(/aria-label="For you, 3 new"[\s\S]*>3</);
		expect(entry({ ...member, forYouNew: 60, waitingResponses: 40 })).toMatch(/aria-label="For you, 60 new, 40 waiting"[\s\S]*>99\+</);
		expect(entry({ ...member, forYouNew: 1, waitingResponses: 200 })).toContain('1 new, 99+ waiting');
	});

	it('is the only place: no link of its own for what waits', () => {
		expect(layout('/', { ...member, waitingResponses: 2 }).body).not.toMatch(/Interactions|href="\/settings\/interactions"/);
	});

	it('has no number when nothing is new or counting failed', () => {
		for (const forYouNew of [0, null]) {
			expect(entry({ ...member, forYouNew })).not.toMatch(/nav-count|aria-label/);
		}
	});
});

it('the mark of a post that arrived goes out of the address', () => {
	nav.arrivals = [];
	nav.goto.mockClear();
	void layout('/').body; // nothing is rendered before it is read
	const arrive = (path: string) => nav.arrivals[0]({ to: { url: new URL(path, 'http://web.test') } });
	arrive('/post/p1');
	expect(nav.goto).not.toHaveBeenCalled();
	arrive('/?held=1&replied=1');
	expect(String(nav.goto.mock.lastCall![0])).toBe('http://web.test/?held=1');
	expect(nav.goto).toHaveBeenLastCalledWith(expect.anything(), { shallow: true, replace: true });
});

describe('the notice of a new version', () => {
	it('is there only once the site was updated, and only offers to reload', () => {
		expect(layout('/').body).not.toContain('RSC was updated');
		updated.current = true;
		const { body } = layout('/');
		updated.current = false;
		expect(body).toMatch(/RSC was updated\.[\s\S]*<button type="button"[^>]*>Reload<\/button>/);
	});
});

it('the line on top is a status, there and empty while nothing is to be said', () => {
	expect(layout('/').body).toMatch(/<div class="update" role="status">(<!--.*?-->|\s)*<\/div>/);
});

describe('the + of the phone', () => {
	const member = { user: { id: 'u1', handle: 'ann', displayName: 'Ann' }, isAnonymous: false };
	const plus = (id: string, me: unknown = member, over: object = {}) => layout(id, me, over).body.match(/<a[^>]*href="\/new"[^>]*>/g) ?? [];

	it('is on every page, and without JavaScript leads to the page /new', () => {
		for (const id of ['/', '/for-you', '/post/[id]', '/u/[handle]', '/settings']) expect(plus(id), id).toHaveLength(1);
		expect(plus('/')[0]).toContain('aria-label="New"');
	});

	it('is not there for a visitor who would have to log in first', () => {
		expect(plus('/', null)).toHaveLength(1);
		expect(plus('/', null, { mustLogInToPost: true })).toHaveLength(0);
	});

	it('leaves one menu in the header: the one under the name', () => {
		const html = layout('/', member).body;
		expect(html.match(/<summary/g)).toHaveLength(1);
		expect(html).not.toContain('Subscribe to a feed');
	});
});

it('the corner says the name of the site', () => {
	const site = { origin: 'http://web.test', name: 'Garden & <b>Co</b>' };
	expect(layout('/', null, { site }).body).toMatch(/<a class="nav-brand" href="\/"[^>]*>Garden &amp; &lt;b>Co&lt;\/b><\/a>/);
});

it('New is there while core does not say who it is, also where a visitor would have to log in', () => {
	expect(layout('/', null, { mustLogInToPost: true, meUnknown: true }).body).toContain('class="btn new-post"');
});
