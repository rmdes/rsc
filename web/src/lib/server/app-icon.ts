// The icon of the installed app. Its address changes with it, so it can be kept for long.
const ORANGE = '1' // raise it when lib/assets/app-icon.png changes
export const versionOf = (at: string | null): string => at ?? ORANGE
export const iconPath = (at: string | null): string => `/app-icon.png?v=${encodeURIComponent(versionOf(at))}`

export interface SiteConfig { site?: { name?: string | null; description?: string | null; icon?: string | null }; palette?: string | null }
export const AWAY = () => new Response('', { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '30' } })
