import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint, getSessionFromCtx, isAPIError } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import type Database from 'better-sqlite3'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { pkce, websiteAddress, WebsiteLoginError, type LoginServer, type WebsiteClient } from './domain/website-login.ts'
import { fixedWindow } from './fixed-window.ts'
import type { Mailer } from './mail.ts'

// "Log in with your website" (docs/superpowers/specs/2026-12-30-website-login-design.md).
// better-auth keeps users and sessions; this adds the way in. A website is a row in `account`.
const PROVIDER = 'website'
const WAIT_MS = 10 * 60_000
const HOUR_S = 3600
const STARTS_PER_HOUR = 120
const ADDS_PER_HOUR = 10 // for one member, apart from the limit above, which strangers can use up

interface Pending { server: LoginServer; asked: string; verifier: string; addTo: string | null }

export function websiteLogin({ sqlite, webOrigin, client, mailer }: { sqlite: Database.Database; webOrigin: string; client: WebsiteClient; mailer: Mailer | null }) {
  const clientId = `${webOrigin}/client-metadata.json`
  // Every login server has a way back of its own. A server ties its code to that address, so a
  // code given for one login cannot be used in a login with another server: somebody else's
  // server could pass a member on to their real one and collect the code (RFC 9700, 4.4). Told
  // by the address the code is redeemed at; a name (`iss`) can be missing or claimed.
  const serverId = (server: LoginServer) => createHash('sha256').update(server.endpoint).digest('hex').slice(0, 32)
  const wayBack = (server: LoginServer) => `${webOrigin}/api/auth/website/callback/${serverId(server)}`
  const starts = fixedWindow(HOUR_S * 1000, STARTS_PER_HOUR)
  const adds = fixedWindow(HOUR_S * 1000, ADDS_PER_HOUR)
  const ownerOf = (website: string) => sqlite.prepare(`SELECT userId FROM account WHERE providerId = ? AND accountId = ?`).pluck().get(PROVIDER, website) as string | undefined
  const websiteOf = (userId: string) => sqlite.prepare(`SELECT accountId FROM account WHERE providerId = ? AND userId = ?`).pluck().get(PROVIDER, userId) as string | undefined
  const refuse = (status: 'BAD_REQUEST' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'TOO_MANY_REQUESTS', code: string) => new APIError(status, { code, message: code })
  // Guests have a session too, but nothing to add a website to.
  const member = async (ctx: Parameters<typeof getSessionFromCtx>[0]) => {
    const session = await getSessionFromCtx(ctx)
    return session && (session.user as { isAnonymous?: boolean | null }).isAnonymous !== true ? session.user : null
  }

  return {
    id: 'website-login',
    endpoints: {
      websiteStatus: createAuthEndpoint('/website', { method: 'GET', requireHeaders: true }, async (ctx) => {
        const user = await member(ctx)
        if (!user) throw refuse('UNAUTHORIZED', 'not-logged-in')
        const row = (await ctx.context.internalAdapter.findAccounts(user.id)).find((a) => a.providerId === PROVIDER)
        // The front page of a site with a rel="me" mark. Offered, never taken without asking.
        const known = row ? [] : (sqlite.prepare(
          `SELECT l.url FROM profile_links l JOIN users u ON u.id = l.user_id WHERE u.auth_user_id = ? AND l.verified_at IS NOT NULL ORDER BY l.position`,
        ).pluck().all(user.id) as string[])
        return ctx.json({
          website: row ? { url: row.accountId, addedAt: row.createdAt, usedAt: row.updatedAt.getTime() > row.createdAt.getTime() ? row.updatedAt : null } : null,
          offer: known.find((url) => websiteAddress(url) === url && new URL(url).pathname === '/' && !new URL(url).search) ?? null,
        })
      }),
      websiteStart: createAuthEndpoint('/website/start', { method: 'POST', requireHeaders: true }, async (ctx) => {
        const { website: typed, add } = Object(ctx.body) as { website?: unknown; add?: unknown }
        let addTo: string | null = null
        if (add === true) {
          const user = await member(ctx)
          if (!user) throw refuse('UNAUTHORIZED', 'not-logged-in')
          if (websiteOf(user.id)) throw refuse('BAD_REQUEST', 'has-one')
          addTo = user.id
        }
        const asked = websiteAddress(typed)
        if (asked === null) throw refuse('BAD_REQUEST', 'address')
        if (!(addTo ? adds.take(addTo) : starts.take())) throw refuse('TOO_MANY_REQUESTS', 'too-many')
        let server: LoginServer
        try {
          server = await client.discover(asked)
        } catch (err) {
          throw refuse('BAD_REQUEST', err instanceof WebsiteLoginError ? err.code : 'unreachable')
        }
        const state = randomBytes(24).toString('base64url')
        const { verifier, challenge } = pkce()
        await ctx.context.internalAdapter.createVerificationValue({
          identifier: `website-login:${state}`, value: JSON.stringify({ server, asked, verifier, addTo } satisfies Pending), expiresAt: new Date(Date.now() + WAIT_MS),
        })
        // Only the browser that started may finish: a link from somebody else would log its
        // reader in as that person.
        const cookie = ctx.context.createAuthCookie('website_state', { maxAge: WAIT_MS / 1000 })
        await ctx.setSignedCookie(cookie.name, state, ctx.context.secret, cookie.attributes)
        const url = new URL(server.endpoint)
        for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: wayBack(server), state, code_challenge: challenge, code_challenge_method: 'S256', me: asked })) url.searchParams.set(k, v)
        return ctx.json({ url: url.href })
      }),
      websiteCallback: createAuthEndpoint('/website/callback/:server', { method: 'GET', requireHeaders: true }, async (ctx) => {
        const cookie = ctx.context.createAuthCookie('website_state')
        const mine = await ctx.getSignedCookie(cookie.name, ctx.context.secret)
        ctx.setCookie(cookie.name, '', { ...cookie.attributes, maxAge: 0 })
        // One value each: a repeated one arrives as a list.
        const { state, code, iss, error } = Object.fromEntries(Object.entries(Object(ctx.query)).filter(([, v]) => typeof v === 'string')) as Partial<Record<string, string>>
        const row = state && mine === state ? await ctx.context.internalAdapter.consumeVerificationValue(`website-login:${state}`) : null
        const pending = row && row.expiresAt.getTime() > Date.now() ? (JSON.parse(row.value) as Pending) : null
        const back = (outcome: string) => {
          const to = new URL(pending?.addTo ? '/settings/website' : '/login', webOrigin)
          to.searchParams.set('website', outcome)
          if (pending) to.searchParams.set('site', pending.asked)
          return ctx.redirect(to.href)
        }
        if (!pending) throw back('expired')
        const { server } = pending
        if (ctx.params.server !== serverId(server)) throw back('refused')
        if (error || !code) throw back('refused')
        // Required, and checked although the address above should do: some servers do not tie the
        // code to it.
        if (iss !== server.issuer) throw back('refused')
        try {
          const website = await client.redeem({ server, asked: pending.asked, code, verifier: pending.verifier, clientId, redirectUri: wayBack(server) })
          if (pending.addTo) {
            const user = await member(ctx)
            if (user?.id !== pending.addTo) throw back('expired')
            // No await between looking and writing: two may come back at once.
            const taken = ownerOf(website)
            if (taken && taken !== user.id) throw back('taken')
            if (websiteOf(user.id)) throw back(taken ? 'added' : 'has-one')
            const now = new Date().toISOString()
            sqlite.prepare(`INSERT INTO account (id, accountId, providerId, userId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`).run(randomUUID(), website, PROVIDER, user.id, now, now)
            await mailer?.send(user.email, 'A website was added to your RSC account',
              `${website} can now log in to your account on ${new URL(webOrigin).host}.\n\nIf this was not you, remove it and change your password: ${webOrigin}/settings/website`)
              .catch((err) => console.error('website mail failed:', err instanceof Error ? err.message : err))
            throw back('added')
          }
          // A guest who logs in this way leaves the guest behind; the sweep takes it.
          const owner = ownerOf(website)
          const user = owner ? await ctx.context.internalAdapter.findUserById(owner) : null
          if (!user?.emailVerified) throw back('nobody')
          const session = await ctx.context.internalAdapter.createSession(user.id)
          await setSessionCookie(ctx, { session, user })
          sqlite.prepare(`UPDATE account SET updatedAt = ? WHERE providerId = ? AND accountId = ?`).run(new Date().toISOString(), PROVIDER, website)
          throw ctx.redirect(`${webOrigin}/`)
        } catch (err) {
          if (isAPIError(err)) throw err // the answers above
          if (!(err instanceof WebsiteLoginError)) console.error('website login failed:', err instanceof Error ? err.message : err)
          throw back(err instanceof WebsiteLoginError && err.code === 'unreachable' ? 'unreachable' : 'refused')
        }
      }),
      websiteRemove: createAuthEndpoint('/website/remove', { method: 'POST', requireHeaders: true }, async (ctx) => {
        const user = await member(ctx)
        if (!user) throw refuse('UNAUTHORIZED', 'not-logged-in')
        sqlite.prepare(`DELETE FROM account WHERE providerId = ? AND userId = ?`).run(PROVIDER, user.id)
        return ctx.json({ ok: true })
      }),
    },
    // Not the way back: without a login of one's own it does nothing, and its answer is a page.
    rateLimit: [{ pathMatcher: (path) => path === '/website/start', window: HOUR_S, max: 20 }],
  } satisfies BetterAuthPlugin
}
