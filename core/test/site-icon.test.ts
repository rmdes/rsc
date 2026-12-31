import { expect, test } from 'vitest'
import { render } from 'takumi-js'
import { container, image } from 'takumi-js/helpers'
import { makeTestApp } from './approval-helper.ts'
import { bigPicture, smallPicture } from './picture-helper.ts'

async function setup() {
  const t = await makeTestApp()
  const admin = await t.admin()
  const put = (bytes: Buffer | string, cookie = admin) => t.app.request('/admin/site-icon', { method: 'PUT', headers: { cookie, 'content-type': 'application/octet-stream' }, body: typeof bytes === 'string' ? bytes : new Uint8Array(bytes) })
  const icon = async () => ((await (await t.send('GET', '/instance/config')).json()) as { site: { icon: string | null } }).site.icon
  return { ...t, admin, put, icon }
}

test('the icon is drawn anew: a square PNG of 512, whatever was sent', async () => {
  const t = await setup()
  expect(await t.icon()).toBeNull()
  expect((await t.app.request('/site-icon')).status).toBe(404)
  const sent = await bigPicture(900, 300)
  const res = await t.put(sent)
  expect(res.status).toBe(200)
  const at = await t.icon()
  expect(at).toMatch(/^\d{4}-\d\d-\d\dT/)
  expect(await res.json()).toEqual({ icon: at })
  const shown = await t.app.request('/site-icon')
  expect([shown.status, shown.headers.get('content-type'), shown.headers.get('x-content-type-options')]).toEqual([200, 'image/png', 'nosniff'])
  const png = Buffer.from(await shown.arrayBuffer())
  expect(png.toString('latin1', 1, 4)).toBe('PNG')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512])
})

test('what is see-through in the picture is white in the icon: a phone would show it black', async () => {
  const t = await setup()
  const dot = container({ style: { width: 300, height: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }, children: [container({ style: { width: 100, height: 100, backgroundColor: '#c2410c' } })] })
  expect((await t.put(Buffer.from(await render(dot, { width: 300, height: 300, format: 'png', emoji: false })))).status).toBe(200)
  const data = Buffer.from(await (await t.app.request('/site-icon')).arrayBuffer())
  const raw = await render(image({ src: 'icon', width: 512, height: 512 }), { width: 512, height: 512, format: 'raw', emoji: false, images: [{ src: 'icon', data }] })
  const pixel = (x: number, y: number) => [...raw.subarray((y * 512 + x) * 4, (y * 512 + x) * 4 + 4)]
  expect(pixel(2, 2)).toEqual([255, 255, 255, 255])
  expect(pixel(256, 256)).toEqual([0xc2, 0x41, 0x0c, 255])
})

test('removed, there is none; a new one has a new time', async () => {
  const t = await setup()
  await t.put(smallPicture)
  const first = await t.icon()
  await new Promise((r) => setTimeout(r, 5))
  await t.put(smallPicture)
  expect(await t.icon()).not.toBe(first)
  expect((await t.send('DELETE', '/admin/site-icon', t.admin)).status).toBe(200)
  expect(await t.icon()).toBeNull()
  expect((await t.app.request('/site-icon')).status).toBe(404)
})

test('only an admin, only a picture, and not too large', async () => {
  const t = await setup()
  const ann = await t.register('ann@x.test')
  expect((await t.put(smallPicture, ann)).status).toBe(403)
  expect((await t.send('DELETE', '/admin/site-icon', ann)).status).toBe(403)
  expect((await t.put(smallPicture, '')).status).toBe(401)
  const no = await t.put('<svg onload="alert(1)"/>')
  expect(no.status).toBe(400)
  expect(((await no.json()) as { error: string }).error).toContain('no picture')
  expect((await t.put('x'.repeat(11 * 1024 * 1024))).status).toBe(413) // at most 10 MB
  expect(await t.icon()).toBeNull()
})
