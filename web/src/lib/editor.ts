// What MarkdownComposer.svelte needs, as files of their own: most pages have no editor.
export const loadEditor = () => Promise.all([
	import('carta-md'),
	import('dompurify'),
	import('remark-breaks'),
	import('rehype-highlight'),
	import('@cartamd/plugin-slash'),
	import('@cartamd/plugin-emoji'),
	import('./MentionList.svelte'),
	import('carta-md/default.css'),
	import('@cartamd/plugin-slash/default.css'),
	import('@cartamd/plugin-emoji/default.css')
])

// Beforehand, so that the worker keeps them for later without a connection. The highlighter asks for more files when it starts.
export async function fetchEditor(): Promise<void> {
	const [{ Carta }] = await loadEditor()
	await new Carta({ sanitizer: false }).highlighter()
}
