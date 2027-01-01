# Feeds, people and the channels' OPML feeds

Approved by rmdes on 2027-01-01 from a drawn page ("Feeds, people and channels in RSC"), with choice A: a private channel has an OPML feed too, at a secret address.

## What it does

- A profile has tabs: **Posts**, **Following** (people only), **Feeds** (feeds only), each with its number. For their owner also **Channels**. The number of followers stays on the profile.
- Following of somebody else has no posts below it any more. Its owner sees the tags they follow there.
- Feeds, for others: public channels as headings with their OPML link, then "Other feeds". Names of private channels are told to nobody.
- Feeds, for its owner: the channels as a filter, and **Select**: tick feeds, then Add to, Remove from, or Unsubscribe (asked once more). Works without JavaScript.
- A feed that stood in the first channel only because it was in no other leaves it when it is added to another.
- Each channel has an OPML feed of the feeds and people in it; tags are left out. Its address holds a random key and works without login. It is made when its owner asks for it or makes the channel public. "New address" ends the old one, and so does making a public channel private.
- A public channel stands on the profile, which names its OPML feed in the head with `rel="blogroll"`. People can have an address, but never stands on the profile: that is the tab Following.
- Words: follow people and tags, subscribe to feeds. Somebody on a connected site is a person.
- `/users/<name>/following.opml` stays, with everything.

## How it is kept

- Migration 55: `channel_opml (user_id, channel_id, key UNIQUE, is_public)`. No row: no address. It goes with the channel and the account.
- `GET /users/:handle/follows` gets `isPerson`, names and logos, and `channels` (only public ones). `GET /users/:handle/stats` counts people and feeds apart.
- New for the owner: `POST /me/channels/:id/feeds`, `POST` and `PUT /me/channels/:id/opml`, `POST /me/subscriptions/remove` (one feed after the other: a feed nobody else follows goes with its posts, which takes time).
- `GET /users/:handle/opml/:key` answers 404 for a wrong key, a wrong member, and a member who is not visible. It contains only what the public list has: active subscriptions of allowed feeds, visible people.

## Tasks

1. Core: migration, store, routes, tests.
2. Web: the head of a profile and its tabs, the three pages, one set of actions, the OPML route, tests.
3. Words, offline rules, MASTER.md, using.md, API.md, CLAUDE.md. Browser at 390 and 1100 px, light and dark, without JavaScript. Rehearsal of migration 55. Independent review. Then rmdes's yes.
