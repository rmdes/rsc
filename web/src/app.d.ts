// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		interface Locals {
			gone?: true // set by load: the page answers 410
		}
		interface PageData {
			meta?: import('#lib/types.ts').PageMeta
			site?: import('#lib/types.ts').Site
		}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
