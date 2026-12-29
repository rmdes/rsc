import { describe, it, expect, vi } from 'vitest';
import { render } from 'svelte/server';
import { createRawSnippet } from 'svelte';

const route = vi.hoisted(() => ({ id: '/' as string }));
vi.mock('$app/state', () => ({ page: { route, url: new URL('http://web.test/'), data: {}, params: {} }, navigating: {} }));
vi.mock('$app/forms', () => ({ enhance: () => ({}) }));
vi.mock('$app/env', () => ({ browser: false }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn(), afterNavigate: vi.fn(), beforeNavigate: vi.fn() }));
const { default: Layout } = await import('./+layout.svelte');

const head = (id: string) => {
	route.id = id;
	const data = { me: null, accounts: [], tab: 'all', tabLabels: { local: '', all: '', following: '', federated: '' }, tabSubtitles: {}, site: { origin: 'http://web.test', name: 'web.test' } };
	return render(Layout, { props: { data, children: createRawSnippet(() => ({ render: () => '<p>page</p>' })) } as never }).head;
};

describe('the site-wide feed link', () => {
	it('is on every page but an author\'s, where readers would take it for the author\'s feed', () => {
		for (const id of ['/', '/post/[id]', '/u/[handle]/following']) expect(head(id)).toContain('href="/users/rss.xml"');
		expect(head('/u/[handle]')).not.toContain('/users/rss.xml');
	});
});
