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

// The ground of each palette in light and dark, as in app.css (a test compares them): for the bar of the phone, which knows no CSS.
export const GROUNDS: Record<Palette, readonly [light: string, dark: string]> = {
	rsc: ['#ffffff', '#17151b'], solarized: ['#fdf6e3', '#002b36'], nord: ['#eceff4', '#2e3440'], gruvbox: ['#fbf1c7', '#282828'], catppuccin: ['#eff1f5', '#1e1e2e']
}
// For a device in light and one in dark. Whoever chose one of the two has it on both.
export function barColours({ mode, palette }: Look): readonly [string, string] {
	const [light, dark] = GROUNDS[palette]
	return mode === 'auto' ? [light, dark] : mode === 'light' ? [light, light] : [dark, dark]
}
