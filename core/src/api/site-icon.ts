import type { Hono } from 'hono'
import { isReadable, squarePicture } from '../cards/draw.ts'
import type { Service } from '../domain/service.ts'
import type { createPictureStore } from './picture-routes.ts'

// The icon of the site on a phone that has RSC installed. One picture in the settings, drawn anew; phones
// make it smaller themselves. site_icon_at is its version, so that web can let it be cached.
const ICON = 'site_icon', AT = 'site_icon_at'

// Below the gate for /admin/*.
export function mountSiteIconRoutes(app: Hono, { service, pictures }: { service: Service; pictures: ReturnType<typeof createPictureStore> }): void {
  app.put('/admin/site-icon', pictures.oneOfFew, pictures.upTo, async (c) => {
    const bytes = Buffer.from(await c.req.arrayBuffer())
    if (!(await isReadable(bytes))) return c.json({ error: 'that is no picture RSC can read (JPEG, PNG, WebP or GIF, at most 16 megapixels)' }, 400)
    const icon = new Date().toISOString()
    await service.setSetting(ICON, (await squarePicture(bytes, { size: 512, ground: '#ffffff', format: 'png' })).toString('base64'))
    await service.setSetting(AT, icon)
    return c.json({ icon })
  })

  app.delete('/admin/site-icon', async (c) => {
    await service.setSetting(AT, '')
    await service.setSetting(ICON, '')
    return c.json({ ok: true })
  })

  app.get('/site-icon', async (c) => {
    const png = await service.getSetting(ICON)
    if (!png) return c.json({ error: 'not found' }, 404)
    return c.body(new Uint8Array(Buffer.from(png, 'base64')), 200, { 'content-type': 'image/png', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' })
  })
}
