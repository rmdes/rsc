# Making events in RSC (step 2 of events)

Approved by rmdes on 2026-12-31 from a drawn page. Step 1 (events from other sites, RSVPs) is in `2026-12-31-events.md`.

**Goal:** a member posts an event; its page shows who goes, from RSC and from other sites.

**How it is built:** an event is a post with a title and one row in `post_events` (the same `EventDto` as events from
elsewhere, and `cancelled`). Everything that already shows an `EventDto` shows it. An answer from elsewhere is a
webmention of kind `reply` with a row in `webmention_answers`, so the member's choice for replies holds for it.

## Rules

- Only name and start are needed. The time is kept as written, with the zone of the writer's device.
- One person counts once, with the latest answer. Everybody sees the names.
- Cancelling keeps the page and cannot be taken back; deleting works as for any post.
- Registered, approved members only. Migration 51, tables of their own.

## Core

1. `domain/event.ts`: `eventInput` (what a form or an app says, with the word for what is wrong), `cancelled`.
2. Migration 51: `post_events (post_id, event, changed_at)`, `webmention_answers (webmention_id, answer)`.
3. `logical/local.ts`: `createLocalPost` and `editLocalPost` take `event`; `cancelEvent`. A changed date, place or
   cancelling sets `changed_at`, tells the feed and queues webmentions.
4. `logical/event-text.ts`: the marks in our feed (`h-event`), and reading a single `h-event` from the text of a feed
   entry. Read when shown, not stored: nothing old looks edited. The date is in the markdown too, for older sites.
5. `logical/going.ts`: who goes. Joins people by their address, their proven links and the address of the answer.
6. `webmentions/`: an RSVP keeps its answer; one without words stands only in the list. A changed event is told to
   the pages of those answers.
7. For you: an event one answered, when date or place change or it is cancelled.
8. `apps/micropub.ts`: `h-event`, also changed and asked for. `networks/`: text for Mastodon and Bluesky, `h-event` for the own site.
9. Routes: `event` in `POST /posts` and `PATCH /posts/:id`, `POST /posts/:id/cancel`, `goes` in `GET /post/:id/thread`.

## Web

1. Event in New (window and `/new`, without scripts too), on a phone two rows of five.
2. The event page: who goes, "Add to calendar" (`/post/:id/event.ics`, on every event), cancelled.
3. Editing with date and place; "Cancel the event" behind the three dots.
4. For you; an icon of its own; MASTER.md, guide, API.md, CLAUDE.md.

## Checks

Core and web tests, `tsc`, `svelte-check`, Chrome at phone and desk size, two RSC sites, an independent review.
