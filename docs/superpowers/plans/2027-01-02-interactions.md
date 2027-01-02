# Interactions under a post

Approved by rmdes on 2027-01-02 from a drawn page ("Interactions under a post"), with A: rows by kind. Pictures: A too, they load from where they are; RSC keeps only the address.

**Goal:** below a post one sees who liked, reposted, quoted, bookmarked and mentioned it, with pictures and a small icon for where each came from, and all replies as one conversation.

## Rules

- A row for each kind: likes, reposts, quotes, bookmarks, mentions. In it members here first (no icon), then websites and other RSC sites (globe), Mastodon, Bluesky. The numbers are those at the buttons: one source for both (`core/src/logical/numbers.ts`).
- Only below the post whose page it is. Timelines keep the numbers at the buttons.
- Twenty pictures, then "and 31 more". "Show names" opens the lists, as `<details>`. At most 100 people of a kind are named.
- Bookmarks of members here stay untold: only one that a website sent is a row. Quotes: of members and by feed.
- Answers from Mastodon and Bluesky stand in the conversation by time, below what they answer, without microformats as before. Remove and Block stay at them.
- **Nothing twice.** Bridgy (`brid.gy/<kind>/<network>/…/<id>`) names in its address the id that RSC keeps of an answer or a like. Where RSC read the same there, or it is the copy of a post made here, the webmention is left out wherever webmentions are shown or counted. What was removed there stays away; what waits there does not hide an approved webmention.
- "on brid.gy" becomes the network's name.
- A picture is an https address, never fetched by core. Senders nobody has approved yet show the letter in Settings: their picture would tell them who looks.
- Migration 56: tables `network_pictures`, `webmention_pictures`, `webmention_bridged`. No new columns: a database must go back a version and forward again.

## Tasks

1. Core: `bridged.ts`, migration, pictures in `answers.ts` and `read.ts`, both stores, `seen-by-feed.ts`.
2. Core: rows of people from `numbers.ts`, in the thread's answer; For you and Microsub with pictures.
3. Web: `SourceIcon`, `Avatar`, `Responders`, `ReplyTree`; `ResponseLines` and `FromNetworks` go.
4. For you, Settings, docs, MASTER.md. Browser checks at 320, 390 and 1100 px, dark, without JavaScript. Independent review. Rehearsal of the migration on both servers.
