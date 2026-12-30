import { render } from 'takumi-js'
import { container } from 'takumi-js/helpers'

export const bigPicture = async (width: number, height: number): Promise<Buffer> =>
  Buffer.from(await render(container({ style: { width, height, backgroundColor: '#c2410c' } }), { width, height, format: 'jpeg', quality: 80, emoji: false }))
export const smallPicture = await bigPicture(40, 30)
