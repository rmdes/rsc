import { betterAuth } from 'better-auth'
import type { BetterAuthPlugin } from 'better-auth'
import { anonymous, magicLink, multiSession, openAPI } from 'better-auth/plugins'
import { apiKey } from '@better-auth/api-key'
import { createAuthMiddleware, getSessionFromCtx, APIError } from 'better-auth/api'
import type Database from 'better-sqlite3'
import type { User } from './domain/types.ts'
import type { Mailer } from './mail.ts'
import { deriveIsAdmin } from './api/auth.ts'
import { MAX_API_KEYS_PER_USER } from './api/logical-routes.ts'
import { fixedWindow } from './fixed-window.ts'
import { createWebsiteClient, type WebsiteClient } from './domain/website-login.ts'
import { readPageLogin } from './domain/read-page.ts'
import { websiteLogin } from './website-login-plugin.ts'

export interface AuthDeps {
  sqlite: Database.Database // THE shared handle from repo.raw — never a second connection
  users: {
    getUserByAuthUserId(authUserId: string): Promise<User | undefined>
    setAuthUserId(userId: string, authUserId: string): Promise<void>
    people: { isWaitingAuthUser(authUserId: string): boolean; isBanned(email: string): boolean }
  }
  secret: string
  webOrigin: string
  anonTtlDays: number
  mailer: Mailer | null
  authOpenApi: boolean
  adminEmails: ReadonlySet<string>
  website?: WebsiteClient // tests: a client with a network of their own
}

// Ceilings on the mail an anonymous caller can make this instance send. Each of
// these routes mails an address the CALLER supplies, so without them the instance
// is a mailer anyone can aim at strangers. They count requests, so a known and an
// unknown address get the same answer.
//
// Every route has its own allowance: draining one cannot block another. Accepted
// cost: a site-wide cap is exhaustible, so an attacker with several IPs (see
// MAIL_PER_IP) can deny that one kind of mail until the window rolls. Password
// login never depends on any of them.
//
// The per-recipient cap stops one inbox being bombed. NOT applied to magic links:
// they expire in minutes, so spending a victim's allowance would lock them out,
// the control becoming the attack. Verify and reset links last an hour, so whoever
// spends that allowance has also just delivered the victim working links.
const HOUR_MS = 60 * 60 * 1000
export const MAIL_PER_HOUR = 20
const MAIL_PER_RECIPIENT = 3
const MAIL_PER_IP = { window: 3600, max: 5 }
const MAIL_ROUTES = [
  { path: '/sign-in/magic-link', capRecipient: false },
  { path: '/sign-up/email', capRecipient: true },
  { path: '/send-verification-email', capRecipient: true },
  { path: '/request-password-reset', capRecipient: true },
]

export function createAuth(deps: AuthDeps) {
  const mailCaps = new Map(MAIL_ROUTES.map((r) => [r.path, {
    site: fixedWindow(HOUR_MS, MAIL_PER_HOUR),
    recipient: r.capRecipient ? fixedWindow(HOUR_MS, MAIL_PER_RECIPIENT) : null,
  }]))
  // The admin's registration switch (api/app.ts /admin/settings), read per call.
  const registrationClosed = () =>
    deps.sqlite.prepare(`SELECT 1 FROM instance_settings WHERE key = 'registration' AND value = 'closed'`).get() !== undefined
  // Admins are never banned, even by a domain ban that covers their address.
  const banned = (email: string) => !deps.adminEmails.has(email.toLowerCase()) && deps.users.people.isBanned(email)
  const banRefusal = () => new APIError('FORBIDDEN', { message: "Registration isn't available for this address." })
  const plugins: BetterAuthPlugin[] = [
    magicLink({
      sendMagicLink: async ({ email, url }) => {
        if (!deps.mailer) throw new Error('email is not configured on this instance')
        // A link to an unknown address IS a registration. Closed or banned: send nothing,
        // but answer as usual so the route does not reveal who has an account.
        if ((registrationClosed() || banned(email)) && !deps.sqlite.prepare(`SELECT 1 FROM user WHERE email = ?`).get(email.toLowerCase())) return
        await deps.mailer.send(email, 'Your RSC login link', `Log in: ${url}`)
      },
    }),
    anonymous({
      // Fires on ANY sign-in/sign-up while an anonymous session exists
      // (probed) — registration upgrade AND plain login both land here.
      async onLinkAccount({ anonymousUser, newUser }) {
        const guest = await deps.users.getUserByAuthUserId(anonymousUser.user.id)
        if (!guest) return // guest never acted — nothing to carry over
        const existing = await deps.users.getUserByAuthUserId(newUser.user.id)
        if (existing) return // login into an established account: abandon the guest, the sweep reclaims it
        // Fresh registration: re-point the guest's core row. A throw here
        // aborts better-auth's anon-user deletion (probed ordering) — the
        // guest identity survives a failed re-point.
        await deps.users.setAuthUserId(guest.id, newUser.user.id)
      },
    }),
    websiteLogin({ sqlite: deps.sqlite, webOrigin: deps.webOrigin, client: deps.website ?? createWebsiteClient({ readPageLogin }), mailer: deps.mailer }),
    multiSession({ maximumSessions: 4 }),
    // Both tiers ride ONE apiKey() call as an array of configs — NOT two
    // separate apiKey() calls. apiKey() returns a single plugin object with
    // a fixed `id: "api-key"` (installed source,
    // @better-auth/api-key/dist/index.mjs:2318+); better-auth keys its
    // plugin registry by that id, so a second apiKey() call replaces the
    // first wholesale instead of adding to it — confirmed empirically
    // (configId:'user' started throwing NO_DEFAULT_API_KEY_CONFIGURATION_FOUND
    // the moment a second, separate apiKey({configId:'admin'}) call was
    // added). Passing an array is the plugin's own documented multi-config
    // shape (same file: `Array.isArray(_configurations) ? _configurations : [...]`).
    apiKey([
      // Phase 2 of the external-API design (2026-07-30): one named config for
      // personal read-only keys. Only the permissions phase 2's routes check
      // are registered here — write/follows/profile land with phase 3, not
      // pre-declared now.
      {
        configId: 'user',
        references: 'user',
        defaultPrefix: 'rsc_',
        // A conservative shared default a personal read-only script won't hit
        // under normal use; per-key override stays available via the plugin's
        // own createApiKey options if a future caller needs more.
        rateLimit: { enabled: true, timeWindow: 1000 * 60 * 60, maxRequests: 300 },
        permissions: {
          defaultPermissions: {},
        },
      },
      // Phase 4: the admin tier. Never self-serve — no route offers this
      // configId to a regular user. rateLimit reuses the user tier's own
      // conservative default (a scripted admin client crossing 300 req/hr is
      // already anomalous); defaultPrefix is distinct so an admin key is
      // visually distinguishable from a personal one at a glance.
      {
        configId: 'admin',
        references: 'user',
        defaultPrefix: 'rsc_admin_',
        rateLimit: { enabled: true, timeWindow: 1000 * 60 * 60, maxRequests: 300 },
        permissions: {
          defaultPermissions: {},
        },
      },
    ]),
    // Final review Finding 3: Task 5's registered-only guard only covers this
    // app's OWN POST /me/api-keys — better-auth's plugin-mounted REST
    // endpoint (/api-key/create, still live under the /api/auth/* catch-all)
    // had no equivalent guard, so an anonymous guest session could mint a
    // real (if currently permission-less) key directly via better-auth's own
    // API, an unbounded row-growth path in the new `apikey` table. Real
    // mechanism confirmed by reading the installed source, not guessed: a
    // hand-rolled BetterAuthPlugin's `hooks.before` (matcher + handler) is
    // how better-auth's own bundled plugins do exactly this (e.g.
    // node_modules/better-auth/dist/plugins/phone-number/index.mjs) — there
    // is no such option inside apiKey()'s own config surface. getSessionFromCtx
    // is the same helper the plugin's createApiKey handler itself uses; the
    // `ctx.request || ctx.headers` check mirrors that handler's own
    // `isClientRequest` test, so this hook is a no-op for this app's own
    // in-process call from POST /me/api-keys (no headers on that call) —
    // that route already enforces registered-only itself, one layer up.
    //
    // Whole-branch final review Finding 1: this same REST endpoint also
    // bypassed Task 2's per-user cap (logical-routes.ts's POST /me/api-keys
    // and POST /admin/api-keys check ONLY their own in-process issuance
    // path). Verified live: 25 consecutive REST /api-key/create calls for one
    // user all succeeded against a cap of 20. This is the one existing gate
    // every real HTTP create request already passes through, so the cap
    // check lives here rather than as a sixth patch — reads the `apikey`
    // table directly via the shared sqlite handle (no UserDirectory
    // plumbing needed; deps.sqlite is already in scope). configId defaults
    // to 'user' when the request omits it, matching the cap's per-tier
    // counting in logical-routes.ts; the real create handler independently
    // 400s a request with neither a real 'default' config nor an explicit
    // configId (installed source, resolveConfiguration in
    // @better-auth/api-key/dist/index.mjs), so this default only matters for
    // what gets counted, not for whether the request is otherwise valid.
    {
      id: 'reject-anon-api-key-create',
      hooks: {
        before: [
          {
            matcher: (ctx) => ctx.path === '/api-key/create',
            handler: createAuthMiddleware(async (ctx) => {
              if (!ctx.request && !ctx.headers) return // server-only call — not a real HTTP request
              const session = await getSessionFromCtx(ctx)
              if ((session?.user as { isAnonymous?: boolean | null } | undefined)?.isAnonymous === true) {
                throw new APIError('FORBIDDEN', { message: 'registration required' })
              }
              const userId = session?.user.id
              if (!userId) return // no session at all — the real handler 401s this itself
              if (deps.users.people.isWaitingAuthUser(userId)) {
                throw new APIError('FORBIDDEN', { message: 'available once your account is approved' })
              }
              const configId = (ctx.body as { configId?: string } | undefined)?.configId ?? 'user'
              const row = deps.sqlite.prepare(`SELECT COUNT(*) AS n FROM apikey WHERE referenceId = ? AND configId = ?`).get(userId, configId) as { n: number }
              if (row.n >= MAX_API_KEYS_PER_USER) {
                throw new APIError('FORBIDDEN', { message: 'api key limit reached' })
              }
            }),
          },
        ],
      },
    },
    // The ONLY authoritative gate on configId:'admin' — see this plan's
    // Global Constraints. Covers BOTH create and update (the spec's
    // "Enforcement correction, rev 2" explicitly calls out update too, since
    // create then update-with-configId otherwise risks a bypass, though in
    // practice `configId` on update is used only to LOOK UP a key, not
    // reassign one — checked anyway, cheap and correct either way). Same
    // is-this-a-real-HTTP-request guard as reject-anon-api-key-create
    // above: an in-process call (no ctx.request/ctx.headers) is this app's
    // own code, already trusted one layer up.
    //
    // Rev 2 (ponytail-review Critical finding): does NOT also scan
    // ctx.body.permissions for admin.* keys, unlike rev 1's draft. That
    // check was dead on every path this hook can observe: a real HTTP
    // request carrying ANY `permissions` field — admin.* or not — is
    // already rejected by the plugin's own SERVER_ONLY_PROPERTY check
    // (@better-auth/api-key/dist/index.mjs:730-738/1481-1489) regardless of
    // admin status, and an in-process call never reaches this hook at all
    // (no ctx.request/ctx.headers, same early return as below) — which is
    // exactly why POST /admin/api-keys (Task 2) enforces its OWN
    // permission whitelist instead of relying on this hook for that part.
    {
      id: 'reject-non-admin-admin-key',
      hooks: {
        before: [
          {
            matcher: (ctx) => ctx.path === '/api-key/create' || ctx.path === '/api-key/update',
            handler: createAuthMiddleware(async (ctx) => {
              if (!ctx.request && !ctx.headers) return
              const body = ctx.body as { configId?: string } | undefined
              if (body?.configId !== 'admin') return
              const session = await getSessionFromCtx(ctx)
              const isAdmin = session
                ? deriveIsAdmin(session.user as { email?: string | null; emailVerified?: boolean | null }, deps.adminEmails)
                : false
              if (!isAdmin) throw new APIError('FORBIDDEN', { message: 'admin only' })
            }),
          },
        ],
      },
    },
    // The mail ceilings (constants above). Placed here, not in app.ts's MAIL_GATED
    // handler, because reading the body there means c.req.json(), which consumes
    // c.req.raw's body and hands better-auth an unusable request unless explicitly
    // cloned; ctx.body is already parsed on this seam. Same before-hook shape as
    // the two plugins above.
    {
      id: 'cap-mail-volume',
      hooks: {
        before: [
          {
            matcher: (ctx) => mailCaps.has(ctx.path ?? ''),
            handler: createAuthMiddleware(async (ctx) => {
              if (!ctx.request && !ctx.headers) return // server-only call — this app's own code, trusted
              const to = String((ctx.body as { email?: unknown } | undefined)?.email ?? '').trim().toLowerCase()
              // Refused here as well as in databaseHooks below: better-auth turns a
              // 403 from user creation into a fake "check your inbox" success.
              if (ctx.path === '/sign-up/email' && registrationClosed()) {
                throw new APIError('FORBIDDEN', { message: 'Registration is closed on this site.' })
              }
              if (ctx.path === '/sign-up/email' && banned(to)) throw banRefusal()
              const { site, recipient } = mailCaps.get(ctx.path)!
              const recipientOk = recipient?.take(to) ?? true
              if (recipientOk && site.take()) return
              if (recipientOk) recipient?.release(to) // keeps the map bounded by the site cap
              throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many emails requested. Please try again later.' })
            }),
          },
        ],
      },
    },
  ]
  // Dev-only OpenAPI reference (spec 2026-07-19). Routes ride the /api/auth/*
  // mount; the web proxy independently 404s them so this never goes public.
  if (deps.authOpenApi) plugins.push(openAPI())

  return betterAuth({
    database: deps.sqlite,
    secret: deps.secret,
    // baseURL is the user-facing origin (the web app). Requests reach this
    // handler proxied by the web server; routing matches on the default
    // basePath /api/auth regardless of host. Anonymous temp-email domains
    // derive from this URL. Redirect flows are unused (JSON responses only).
    baseURL: deps.webOrigin,
    trustedOrigins: [deps.webOrigin],
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true, // hard verification (spec decision)
      revokeSessionsOnPasswordReset: true, // whoever got in with the old one is out
      sendResetPassword: async ({ user, url }) => {
        if (!deps.mailer) throw new Error('email is not configured on this instance')
        await deps.mailer.send(user.email, 'Reset your RSC password', `Reset your password: ${url}`)
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendVerificationEmail: async ({ user, url }) => {
        if (!deps.mailer) throw new Error('email is not configured on this instance')
        await deps.mailer.send(user.email, 'Verify your RSC email', `Verify your email: ${url}`)
      },
    },
    // 4x the sweep TTL: the browser cookie must outlive the idle window even
    // though getSession's rolling refresh isn't relayed yet — relaying it via
    // /me is the real fix (recorded follow-up)
    session: { expiresIn: deps.anonTtlDays * 4 * 86400 },
    // ponytail: per-IP throttle only; CAPTCHA/turnstile if a real flood ever happens
    rateLimit: { enabled: true, customRules: {
      '/sign-in/anonymous': { window: 60, max: 10 },
      // Hourly, so one IP cannot drain a site-wide mail allowance by itself.
      ...Object.fromEntries(MAIL_ROUTES.map((r) => [r.path, MAIL_PER_IP])),
    } },
    // disableOriginCheck defaults to true under NODE_ENV=test (better-auth's
    // isTest() shortcut) — pin it off so CSRF/origin checks are real in our
    // own (vitest) test suite too, not just in production.
    // Core is never browser-facing: /api/auth traffic arrives from the web
    // layer, which sets x-forwarded-for from SvelteKit's getClientAddress()
    // (itself resolved from the edge proxy, not client-spoofable). Trust that
    // header so the per-IP rate limits use the real client, not one shared
    // global bucket (probed: session.ipAddress then reflects the header).
    advanced: { cookiePrefix: 'rsc', disableOriginCheck: false, ipAddress: { ipAddressHeaders: ['x-forwarded-for'] } },
    // Backstop for the registration switch and bans: every way to create an account ends here,
    // including a magic link that was mailed before registration closed or the ban.
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if ((user as { isAnonymous?: boolean | null }).isAnonymous !== true && registrationClosed()) {
              throw new APIError('FORBIDDEN', { message: 'Registration is closed on this site.' })
            }
            if ((user as { isAnonymous?: boolean | null }).isAnonymous !== true && banned(user.email)) throw banRefusal()
          },
        },
      },
    },
    plugins,
  })
}

export type Auth = ReturnType<typeof createAuth>
