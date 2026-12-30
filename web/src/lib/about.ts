import type { Site } from './types'

// The about page until the admin writes one (Admin → About page), and what they start from. About
// this site first; the software gets the last paragraph. In Markdown.
export const defaultAbout = (site: Site): string => `${site.description}

- **Read** what people here write, and what they follow from other websites.
- **Post** with text and pictures. Everybody here also has a feed that others can follow.
- **Follow** people here, or any website that has a feed.
- **Reply** from here, or from your own website. The answers come together in one conversation.

This site runs [RSC](https://github.com/rmdes/rsc), Really Simple Conversations: open source, and inspired by Dave Winer's [Textcasting](https://textcasting.org) and [rss.chat](https://github.com/scripting/rss.chat) and by the [IndieWeb](https://indieweb.org). How it works, and how to run your own, is on [GitHub](https://github.com/rmdes/rsc).`
