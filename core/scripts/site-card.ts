import { writeFileSync } from 'node:fs'
import { render } from 'takumi-js'
import { container, image, text } from 'takumi-js/helpers'
import { FONTS } from '../src/cards/draw.ts'

// Redraws web/static/site-card.jpg, the default preview image ("Post with a signal").
// Run by hand after changing it: node core/scripts/site-card.ts
const G = '#f3f2f2', K = '#201e1d', O = '#c2410c'
const wave = (r: number): string => `<path d="M${660 + r * 0.707} ${120 - r * 0.707}A${r} ${r} 0 0 1 ${660 + r * 0.707} ${120 + r * 0.707}" fill="none" stroke="${O}" stroke-width="22"/>`
const bar = ([x, y, w]: number[]): string => `<rect x="${x}" y="${y}" width="${w}" height="64" fill="${K}"/>`
const shapes = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect x="70" y="78" width="560" height="84" fill="${O}"/>${[40, 78, 116].map(wave).join('')}${[[190, 212, 640], [310, 320, 520], [190, 428, 420]].map(bar).join('')}<path d="M112 162V424Q112 460 148 460H190M232 276V316Q232 352 268 352H310M112 162V208Q112 244 148 244H190" fill="none" stroke="${K}" stroke-width="12"/></svg>`
const words = (left: number, top: number, fontSize: number, s: string) =>
  text(s, { position: 'absolute', left, top, fontSize, fontWeight: 800, color: K, lineHeight: 1 })

const jpeg = await render(container({
  style: { position: 'relative', width: 1200, height: 630, backgroundColor: G, fontFamily: 'Archivo' },
  children: [
    image({ src: `data:image/svg+xml;base64,${Buffer.from(shapes).toString('base64')}`, width: 1200, height: 630, style: { position: 'absolute', left: 0, top: 0 } }),
    words(66, 522, 84, 'RSC'),
    words(280, 552, 40, 'Really Simple Conversations'),
  ],
}), { width: 1200, height: 630, format: 'jpeg', quality: 90, fonts: FONTS, emoji: false })
writeFileSync(new URL('../../web/static/site-card.jpg', import.meta.url), jpeg)
