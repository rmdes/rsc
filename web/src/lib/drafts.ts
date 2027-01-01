// What POST /drafts answers (routes/drafts).
export type Code = 'login' | 'other' | 'session' | 'changed' | 'response' | 'had' | 'full'
export type Said = { ok: true; id: string | null; held: boolean; location: string } | { code?: Code; error: string; link?: string }
