import { readFileSync } from 'node:fs'
import { measure, render } from 'takumi-js'
import { container, image, text } from 'takumi-js/helpers'

// The only runtime file that knows the drawing library. It never touches the network:
// fonts, shapes and the photo are bytes, and `emoji: false` draws emoji from our font
// (Takumi's default downloads pictures).
const font = (name: string, weight: number, file: string) =>
  ({ name, weight, style: 'normal' as const, data: readFileSync(new URL(`../../assets/fonts/${file}.ttf`, import.meta.url)) })
export const FONTS = [font('Archivo', 800, 'Archivo-800'), font('Noto Emoji', 700, 'NotoEmoji-700')]

const GROUND = '#f3f2f2', INK = '#201e1d', ACCENT = '#c2410c'
const svg = (w: number, h: number, body: string): string =>
  `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`).toString('base64')}`
const arc = (x: number, y: number, r: number): string =>
  `<path d="M${x + r * 0.707} ${y - r * 0.707}A${r} ${r} 0 0 1 ${x + r * 0.707} ${y + r * 0.707}" fill="none" stroke="${ACCENT}" stroke-width="19"/>`
const WAVES = svg(140, 170, `<circle cx="16" cy="85" r="15" fill="${ACCENT}"/>${[40, 78, 114].map((r) => arc(12, 85, r)).join('')}`)
const THREAD = svg(70, 110, `<path d="M6 0V54Q6 92 44 92H64" fill="none" stroke="${INK}" stroke-width="10"/>`)
const PHOTO = 'post:photo'

// One visible character, so a flag or a joined emoji stays whole.
const graphemes = new Intl.Segmenter()
const initial = (name: string): string =>
  (graphemes.segment(name.replace(/^@/, ''))[Symbol.iterator]().next().value?.segment ?? '?').toUpperCase()

// A decoded photo is the one large thing here: at the pixel limit below, up to 200 MB for a
// moment, whatever its file size. Four at once took more memory than core has, so photos
// are opened one at a time, by the check and by the card alike. This holds on to the work
// itself, not to its caller: a decode whose caller gave up still finishes first.
// `cache: 'none'`: Takumi otherwise keeps over 100 MB of decoded photos we never reuse.
let lastPhoto: Promise<unknown> = Promise.resolve()
function onePhoto<T>(work: () => Promise<T>): Promise<T> {
  const mine = lastPhoto.then(work)
  lastPhoto = mine.catch(() => {}) // a failure must not stop the ones behind it
  return mine
}

const isPng = (head: string): boolean => head.startsWith('\x89PNG\r\n\x1a\n')
const isGif = (head: string): boolean => head.startsWith('GIF8')
const headOf = (b: Buffer): string => b.toString('latin1', 0, 12)

// The photo, filling width × height. Takumi turns it upright, as the camera noted it (since 2.24).
const upright = (width: number, height: number) =>
  image({ src: PHOTO, width, height, style: { flexShrink: 0, objectFit: 'cover' } })

// Comics, charts and screenshots come as PNG or GIF and lose their point when cropped:
// shown whole, on white. Photos (JPEG, WebP) fill their side of the card.
// ponytail: told by file type; a WebP screenshot is still cropped.
const picture = (photo: Buffer) => isPng(headOf(photo)) || isGif(headOf(photo))
  ? image({ src: PHOTO, width: 560, height: 630, style: { flexShrink: 0, objectFit: 'contain', padding: 36, backgroundColor: '#ffffff' } })
  : upright(430, 630)

// The middle of a picture as a square, drawn anew, so nothing else in the file (where it was taken, for one)
// is kept: a profile picture, or the icon of the site. Photo bytes must have passed isReadable.
export async function squarePicture(photo: Buffer, { size = 256, ground = GROUND, format = 'jpeg' as 'jpeg' | 'png' } = {}): Promise<Buffer> {
  const node = container({ style: { width: size, height: size, display: 'flex', backgroundColor: ground }, children: [upright(size, size)] })
  return Buffer.from(await onePhoto(() => render(node, {
    width: size, height: size, ...(format === 'png' ? { format } : { format, quality: 82 }), emoji: false,
    images: [{ src: PHOTO, data: photo, cache: 'none' as const }],
  })))
}

// A picture of a post: whole, upright, at most this long on either side, on white, and drawn
// anew as above. Photo bytes must have passed isReadable. maxBytes: for other networks, which
// take no larger file: it is drawn smaller until it fits.
const LONGEST = 1600
export async function fitPicture(photo: Buffer, maxBytes = Infinity): Promise<Buffer> {
  const images = [{ src: PHOTO, data: photo, cache: 'none' as const }]
  for (let longest = LONGEST; ;) {
    const [jpeg, long] = await onePhoto(async () => {
      const { width: w, height: h } = await measure(image({ src: PHOTO }), { emoji: false, images })
      const scale = Math.min(1, longest / Math.max(w, h))
      const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale))
      const node = container({ style: { width, height, display: 'flex', backgroundColor: '#ffffff' }, children: [upright(width, height)] })
      return [Buffer.from(await render(node, { width, height, format: 'jpeg', quality: 85, emoji: false, images })), Math.max(width, height)] as const
    })
    if (jpeg.length <= maxBytes) return jpeg
    longest = long * Math.min(0.9, Math.sqrt(maxBytes / jpeg.length))
  }
}

export interface CardContent { name: string; body: string; site: string }

// Photo bytes must have passed isReadable.
export async function drawCard({ name, body, site }: CardContent, photo: Buffer | null): Promise<Buffer> {
  const n = [...body].length
  const size = (n < 45 ? 82 : n < 100 ? 62 : n < 160 ? 52 : 44) * (photo ? 0.82 : 1)
  const bold = { fontWeight: 800, color: INK }
  const node = container({
    style: { width: 1200, height: 630, display: 'flex', backgroundColor: GROUND, fontFamily: 'Archivo, Noto Emoji' },
    children: [
      container({
        style: { flexGrow: 1, flexShrink: 1, minWidth: 0, display: 'flex', flexDirection: 'column', padding: '56px 40px 34px 72px' },
        children: [
          container({
            style: { display: 'flex', alignItems: 'center', gap: 24, height: 84 },
            children: [
              container({
                style: { width: 84, height: 84, flexShrink: 0, backgroundColor: ACCENT, display: 'flex', alignItems: 'center', justifyContent: 'center' },
                children: [text(initial(name), { fontSize: 54, fontWeight: 800, color: GROUND })],
              }),
              text(name, { ...bold, fontSize: 42, lineClamp: 1, wordBreak: 'break-all', flexShrink: 1, minWidth: 0 }),
              ...(photo ? [] : [image({ src: WAVES, width: 110, height: 134, style: { marginLeft: 'auto', marginRight: 20, flexShrink: 0 } })]),
            ],
          }),
          container({
            style: { display: 'flex', flexGrow: 1, minHeight: 0 },
            children: [
              image({ src: THREAD, width: 70, height: 110, style: { marginLeft: 36, flexShrink: 0 } }),
              text(body, { ...bold, fontSize: size, lineHeight: 1.14, letterSpacing: '-0.015em', lineClamp: 5, overflowWrap: 'anywhere', marginTop: 46, marginLeft: 12, flexShrink: 1, minWidth: 0 }),
            ],
          }),
          container({ style: { height: 4, backgroundColor: INK } }),
          text(site, { ...bold, fontSize: 40, marginTop: 12, lineClamp: 1, wordBreak: 'break-all' }),
        ],
      }),
      ...(photo ? [picture(photo)] : []),
    ],
  })
  const draw = () => render(node, {
    width: 1200, height: 630, format: 'jpeg', quality: 88, fonts: FONTS, emoji: false,
    images: photo ? [{ src: PHOTO, data: photo, cache: 'none' as const }] : [],
  })
  return Buffer.from(await (photo ? onePhoto(draw) : draw()))
}

// Only these formats, told by their first bytes before Takumi sees them. An SVG reports
// its outer size while it can hold a far larger picture inside.
const isRaster = (b: Buffer): boolean => {
  const head = headOf(b)
  return head.startsWith('\xff\xd8\xff') || isPng(head) || isGif(head) || (head.startsWith('RIFF') && head.endsWith('WEBP'))
}

// Takumi leaves out a picture it cannot decode and only logs it, which would leave a
// blank strip. Draw it 4×4 on nothing: no visible pixel means it is not usable.
// The size is read first, without decoding: a 200 KB file can unpack to 8,000×8,000.
const MAX_PIXELS = 16_000_000
export async function isReadable(photo: Buffer): Promise<boolean> {
  if (!isRaster(photo)) return false
  const images = [{ src: PHOTO, data: photo, cache: 'none' as const }]
  return onePhoto(async () => {
    const { width, height } = await measure(image({ src: PHOTO }), { emoji: false, images })
    if (!width || width * height > MAX_PIXELS) return false
    const pixels = await render(
      image({ src: PHOTO, width: 4, height: 4, style: { objectFit: 'cover' } }),
      { width: 4, height: 4, format: 'raw', emoji: false, images },
    )
    return pixels.some((v, i) => i % 4 === 3 && v > 0)
  }).catch(() => false) // cut off or corrupt: Takumi throws for some of these
}
