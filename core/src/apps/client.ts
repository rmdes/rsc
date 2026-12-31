// Who an app says it is (https://indieauth.spec.indieweb.org/#client-information-discovery): its name is the
// address of a page, which says the rest (read-app.ts).
import type { PageAnswer } from '../domain/fetch-page.ts'
import { webUrl } from '../webmentions/rules.ts'

// name: a stranger's word, as plain text.
export interface AppPage { name: string | null; redirects: string[] }

// Such an address names an app; no other does.
export function appAddress(v: unknown): URL | null {
  const u = webUrl(v)
  if (!u || u.protocol !== 'https:' || typeof v !== 'string' || u.href !== v || u.hash || u.username || u.password || u.port || !u.hostname.includes('.') || /^[\d.]+$|^\[/.test(u.hostname)) return null
  return u
}

// Whether the app may be answered at `back`: on its own site, or at an address its page names. Exactly that one.
export function mayGoBack(app: URL, page: AppPage, back: string): boolean {
  if (!URL.canParse(back) || back.length > 2048) return false
  const u = new URL(back)
  if (u.hash || u.username || u.password || /^(?:javascript|data|blob|file|about|view-source):$/.test(u.protocol)) return false
  return u.origin === app.origin || page.redirects.includes(u.href)
}

// As people know it: its host and path.
export const placeOf = (app: string): string => app.replace(/^https:\/\//, '').replace(/\/$/, '')

export function createAppReader({ fetchPage, readPage }: { fetchPage: (url: string) => Promise<PageAnswer>; readPage: (html: string, url: string) => Promise<AppPage> }) {
  return async (app: URL): Promise<AppPage | null> => {
    const answer = await fetchPage(app.href)
    // Its page may lead elsewhere, but not to another site's word about it.
    if (answer.kind !== 'page' || new URL(answer.url).origin !== app.origin) return null
    return readPage(answer.html, app.href).catch(() => null)
  }
}
export type AppReader = ReturnType<typeof createAppReader>
