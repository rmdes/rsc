// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	interface Window { rscInstall?: { prompt(): Promise<unknown> } | null }
	namespace App {
		// interface Error {}
		interface Locals {
			gone?: true // set by load: the page answers 410
			look?: import('#lib/look.ts').Look // set by the layout's load for <html>
			viewer?: string // whose page it is, for the service worker: a member's id, or '-' (layout's load)
			down?: true // core did not answer: such a page is not kept
		}
		interface PageData {
			meta?: import('#lib/types.ts').PageMeta
			site?: import('#lib/types.ts').Site
			look?: import('#lib/look.ts').Look
			views?: Record<import('#lib/views.ts').Place, import('#lib/views.ts').View>
		}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
