import { test, expect } from 'vitest'
import { mailReview } from '../src/review-mail.ts'
import { makeTestApp } from './approval-helper.ts'

const H = 3600_000
test('at most one mail a day while someone waits; a failed send is retried', async () => {
  const t = await makeTestApp()
  let fail = false
  const sent: string[] = []
  const mailer = { send: async (to: string, _s: string, text: string) => { if (fail) throw new Error('smtp down'); sent.push(`${to} ${text}`) } }
  const run = (now: number) => mailReview({ people: t.repo.people, settings: t.repo, mailer, adminEmails: new Set(['boss@x.test', 'two@x.test']), webOrigin: 'https://web.test', now })
  const t0 = Date.parse('2026-12-28T10:00:00Z')
  expect(await run(t0)).toBe(false) // nobody waits
  const g = await t.guest(); await t.send('POST', '/posts', g, { content: 'hi' })
  fail = true
  await expect(run(t0 + H)).rejects.toThrow('smtp down')
  fail = false
  expect(await run(t0 + 2 * H)).toBe(true)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('boss@x.test, two@x.test')
  expect(sent[0]).toContain('https://web.test/admin/review')
  expect(await run(t0 + 3 * H)).toBe(false)
  expect(await run(t0 + 26 * H)).toBe(true) // still waiting a day later
  expect(await mailReview({ people: t.repo.people, settings: t.repo, mailer: null, adminEmails: new Set(['boss@x.test']), webOrigin: '', now: t0 + 60 * H })).toBe(false)
  expect(await mailReview({ people: t.repo.people, settings: t.repo, mailer, adminEmails: new Set(), webOrigin: '', now: t0 + 60 * H })).toBe(false) // nobody to mail
  expect(sent).toHaveLength(2)
})
