// The reader's colours, in a cookie: "dark.nord". The palettes themselves are in app.css.
export const MODES = { auto: 'Auto', light: 'Light', dark: 'Dark' } as const
export const PALETTES = { rsc: 'RSC', solarized: 'Solarized', nord: 'Nord', gruvbox: 'Gruvbox', catppuccin: 'Catppuccin' } as const
export type Mode = keyof typeof MODES
export type Palette = keyof typeof PALETTES
export type Look = { mode: Mode; palette: Palette }

export const LOOK_COOKIE = 'rsc.look'
export const isMode = (m: unknown): m is Mode => typeof m === 'string' && Object.hasOwn(MODES, m)
export const isPalette = (p: unknown): p is Palette => typeof p === 'string' && Object.hasOwn(PALETTES, p)

// `site`: what an administrator chose for everybody who has not chosen.
export function readLook(cookie: string | undefined, site?: unknown): Look {
	const [mode, palette] = (cookie ?? '').split('.')
	return { mode: isMode(mode) ? mode : 'auto', palette: isPalette(palette) ? palette : isPalette(site) ? site : 'rsc' }
}
