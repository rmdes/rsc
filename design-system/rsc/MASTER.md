# RSC design system

What every page of RSC looks like and why. `web/src/app.css` is this text in code: change both or neither.
Agreed on 31 December 2026 (`docs/superpowers/specs/2026-12-31-new-interface-design.md`); the prototype beside
that text decides where this one is silent.

## The idea

A post answers three questions at a glance: who, what kind, what comes with it. Everything else steps back.
Nothing is said twice. The reader decides how much of a post they see, and in which colours.

## Colours

Five palettes, each light and dark: RSC, Solarized, Nord, Gruvbox, Catppuccin. A palette changes colours,
never the layout. Each is six values in `app.css`; the rest is mixed from them.

| Token | Use |
|---|---|
| `--color-background` | the ground |
| `--color-surface` | cards, the chosen one of a few, notices, second buttons |
| `--color-foreground` | text |
| `--color-secondary` | who and when beside the name, hints, icons at rest |
| `--color-accent`, `--color-on-accent` | links, the main button, numbers of new things |
| `--color-accent-hover`, `--color-wash`, `--color-muted`, `--color-border`, `--color-field` | mixed |
| `--color-destructive`, `--color-code-*` | the same in all palettes |
| `--color-web`, `--color-mastodon`, `--color-bluesky`, `--color-on-source` | behind and in the small sign at a picture that says where somebody is; the same in all palettes |

- Text on ground and surface is at least 4.5:1 in all ten. On `--color-wash` only `--color-foreground` is.
- The edge of a field (`--color-field`) is 3:1. `--color-border` only separates and may be fainter.
- Hex values stand in `app.css` and nowhere else. The colours behind letters come from the name (`--hue`), at a
  lightness on which white is readable.
- The server puts the reader's choice on `<html>`: `data-palette`, and `data-theme` unless it is auto (cookie
  `rsc.look`, `lib/look.ts`). `data-palette` works on any element: the samples in the menu use it.

## Letters

Atkinson Hyperlegible Next for everything. Newsreader (`--font-serif`) for headlines of posts, and nothing else.

Seven sizes, `--text-xs` to `--text-3xl`: numbers · times, hints, labels · text · a person's words · headlines in
cards, h3 · headlines, h2 · h1. No eighth. No capitals as labels, no wide spacing. Weights: 400 and 700. Fields are 16px or more,
or a phone zooms in.

## Shapes and room

- Corners: 9px small things and square pictures, 14px fields of text, notices and pictures, 18px cards, windows and menus,
  22px buttons and tabs. People are round.
- Lines are 1px in `--color-border`, and only where whitespace does not do it. Nothing has a thick line as a mark.
- Shadows only on what floats: menus and windows.
- One middle column of 72rem holds everything. One column of posts is 41rem and begins at the left edge, as everything does; a conversation is 46rem, in the middle. No side columns.
- Everything one presses is 44px high and wide, on a computer too.

## Header, footer

The name of the site, the tabs, **New** (a + on phones), the account's picture. Nothing else. On phones the tabs have a line of their own that scrolls
sideways. The tab that is open is bold ink. An administrator's text for a tab is its description.

**New** opens one window on every page. The type comes first (three rows of three on a phone, one row from 768px) and decides the fields; "Add a feed" is a link beside the title, as it is no post. On a phone the window is the whole screen. A dot on it: there are drafts. It opens empty; "Drafts (3)" beside the title, as on the page `/new`, shows
the list of what did not go out (`DraftList.svelte`): rows with a line between them, type and time, first words in bold, below them in the secondary colour what it waits for, in `--color-destructive` why it was refused. Without JavaScript it leads to
the same as a page, `/new`.
While a post is on its way its fields rest (`inert`): paler, and nothing can be typed. Close stays usable.

**The line on top** (`Offline.svelte`), below the header on every page, `role="status"`, 44px, the gap of the header below it. It says from when a kept page is, that something is saved and goes out later, that it is out (with
a link), or that RSC was updated. It never covers anything and has at most one button. The offline page lists what can be read, like the list of drafts.

The menu under the picture: the account, others on this browser, the pages of one's own, light or dark, colours. Somebody without
an account has "Log in", "Register" and the colours.

The footer has the site's own feed and the connected sites.

## A post

| | Person | Feed |
|---|---|---|
| Who | member; member of a connected site; a website a member has proven | everything else |
| Picture | round: photo, else the letter | square: logo, else the letter |
| Name | name and `@handle`, or name and "on site.example" | name, the sign of a feed and the site of its address |
| Words | `--text-lg` | `--text-md`, under a headline |

- Core says which it is. The page never guesses.
- A post not read yet has a dot of 9px in the accent before its time, only in Following and only for the reader (`.dot`, with "Unread" for screen readers). It goes when the post is opened or played, never by scrolling.
- No LOCAL, no REMOTE, no coloured line, no second name. The headline of a feed's post leads to the original, the time to the
  conversation.
- What kind it is stands below the name, a mark with words: "liked", "reposted", "bookmarked", "replied", "quoted", "posted a photo", "posted a video",
  "new recording" (`lib/kinds.ts`). Never the mark alone, except in a list, where the words follow. A note has none, an article has its headline.
- What it is about: a small card; large for a repost (`AboutCard.svelte`). A photo or video stands above its words. Below a like, bookmark or repost
  without words the row acts on what it is about.
- An event (`EventCard.svelte`): the day as a small tile at the left, then its name, weekday and time, the reader's own time if that differs, place and site. Its four answers are one row in the card, the chosen one filled and with a ✓. An answer to it says "is going",
  "is interested", "might go" or "is not going", above the same card without the buttons.
- The page of an event also has "Add to calendar" in the card and below it who goes (`Going.svelte`): Going, Interested and Maybe as small headings with their number, faces of 32px with the name and, from elsewhere, the site; "1 can't go" is
  folded. Cancelled: a line in the wash colour above the card, date and place crossed out, no buttons, and who had answered folded.
- A hashtag is a link in the accent colour. A press opens a small menu at it (`TagMenu.svelte`): all posts, or only those of the post's author. Tags that a feed sends apart from its text are a small row in the secondary colour below the post. A post that stands in
  Following only for a followed tag says so above its author.
- **For you** has three kinds of entries. What waits for approval is one section on top ("Waiting for your OK (2)") on `--color-surface`, in all views the same: the buttons Approve (filled), Hide (outline), Block (folded), and the addresses of an interaction folded, with a summary that says how many links and pictures there are. What has words is a post with its reason above ("Quoted your post"). What has none is a line (`ActsLine.svelte`): icon,
  "**Jane** and 4 others liked", the time, the people (`Faces.svelte`, 36px as below a post), one's own post. In the list a line is one row that unfolds, in the cards one cell.
- **Settings > Moderation** has for each part two kinds side by side or below each other, always in the same order and with their signs: websites (globe), then Mastodon and Bluesky.
- On its own page a post has below it a card with one row for each kind of interaction (`Responders.svelte`): icon, number and word, then pictures of 36px, at most 20, members first, and "and 31 more". "Show names" folds out the same people as a
  list. Small screens put the pictures below the words if they do not fit. Lists of posts have only the numbers at the buttons.
- Whoever is no member has a sign of 18px at the lower right of the picture (`SourceIcon.svelte`): a globe, or the logo of Mastodon or Bluesky. It is never the only sign: the name or the line beside it says it in words.
- Replies from anywhere stand in the one conversation by time, below what they answer.
- **A reply says whom it answers, the same everywhere** (`Answered.svelte`): "In the conversation of Jane: …" in the secondary colour if it began with another post, then a small card with a picture of 28px, name, place and at most two
  lines of text, then the reply. In For you and under Moderation the card is the reader's own post, as "You". In a conversation the order says it; only the post that was opened has a line below its name, "replied to Jane on jane.example",
  and above the conversation stands "You opened a reply by …", which leads down to it. Never an address alone, and never "@" without a name.
- The calendar icon with a check is an answer (RSVP), the one with days an event.
- **New has ten types**, on a phone in two rows of five (nine in three rows of three, if pictures are off). An event has its name, start, end and place above the words, and says whose clock it goes by.
- Below stands the same row everywhere (`ActionBar.svelte`): Reply, Repost, Quote, Like, Bookmark, and "…" at the right. Marks without words, each with a name for
  screen readers and on pointing; numbers at Reply, Repost and Like. What the reader has pressed is filled, in the accent. A press shows at once and goes back with a sentence if it was refused.
- Reply and Quote open the editor right below the post, Reply together with the replies there are. In cards they lead to a page.
- Behind "…": the original, copy the link, Edit, the feed, Remove. It is a native popover.
- **A menu is wholly in sight, wherever its button stands**: below it, else above, else in the middle of the screen (`.post-menu`). A menu whose button is at the left opens to the right. Check in the newest Chrome too: versions differ in where a menu goes that fits nowhere.
- **New on a phone** fits one screen: the card of the page is one row (picture 64px, site, title in two lines), the types are 52px high, the field for words is low and "Use another address"
  stands below the button. The button is in sight at 390 × 760.
- **After a share** (`/share/done`): what was done as the heading, the row of the page, the copies, "Look at it" and "Undo" (outline) beside each other, and one line that says to go back.
- **New after a share** has a hint above the form: "This was shared to RSC." for photos, "This text was shared to RSC." for text. If nothing came, a notice says "What you shared did not arrive. Add it here."
- **Installed on a phone** the site looks as in the browser. The bar of the phone has the ground of the reader's palette (`GROUNDS` in `look.ts`, which a test holds against `app.css`). `viewport-fit=cover`: whatever
  reaches an edge of the screen keeps clear of it with `env(safe-area-inset-*)`, as the one column, the footer, the New window and the player do.
- A reply is a post in small. The post one asked for stands on the surface colour in its conversation and says "You are here".
- Text first, then what comes with it. Pictures in their own colours. Sound and video are the browser's own players.
- **What plays goes on** (`Player.svelte`, `player.svelte.ts`). Out of view of its post it moves, the element itself, to a bar at the bottom of every page: 60px high, at most
  one column wide, play in the accent colour, title and name as a link to the post, the position as a 4px line on its lower edge. Small, it is a 56px round button at the right with
  the position as its rim. A video stands above the bar at the right, 20rem or 56% of the screen; small, it is only heard. "Up next" unfolds above the bar. Nothing else is fixed to
  the bottom of the screen.

## The five views

| View | Shows |
|---|---|
| List | one line; a native `<details>` that unfolds in place |
| Cards | two beside each other: headline and four lines, picture at the side |
| Rich cards | two: large picture, headline, three lines. Without a picture the words are the picture |
| Shortened | one column, cut after about four lines, "Show all"; link cards as a small row, pictures lower |
| Full | one column, everything |

- Every place remembers its own (`lib/views.ts`, cookie `rsc.views`). The switch is a form.
- The whole post is in the page in every view, with the same microformats. Cards keep it `hidden`. The words
  a card shows lead to the post, the links in them where they lead.
- A conversation has no views: always full.
- A new view is one more branch in `PostFrame.svelte`, which all posts and answers share.

## The parts

- **Buttons:** filled in the accent for the one thing to do; `.outline` for the second; `.danger-link` for what
  takes something away, always with a question first (`confirm-gate`, or the browser's).
- **One of a few** (`.segments`): the chosen one stands out from a trough. Views, light or dark, the window's tabs.
- **Tabs of a section** (`.admin-nav`): rounded, the open one on the surface colour.
- **Channels** (`Channels.svelte`): one row above Following that scrolls sideways, All first, then People. Numbers of unread posts in the accent, 999+ at most, none for 0. Below it "12 unread" and "Mark all as read" in one line, gone when nothing is unread.
- **Tabs of a profile** (`ProfileTabs.svelte`): Posts, Following, Feeds, and Channels for its owner, with their numbers, a line in the accent under the open one. Following is people, Feeds is feeds; the words are follow and subscribe. On phones the top of Following, Feeds and Channels has only a small picture, name, `@handle`, the bio and Follow (`short` in `ProfileHeader.svelte`); all of it stands on Posts.
- **Rows of what one follows** (`FollowedRow.svelte`): picture, name, `@handle` or site, and at the right one thing: for its owner a button that says its channels and opens them as ticks, for others Follow.
- **Selecting many** (`SelectFeeds.svelte`): a tick before each row, and a bar that stays at the lower edge of the list: how many, Add to…, Remove from…, Unsubscribe with a question first.
- **Notices** (`.notice`, `.confirm`, `.error`): a rounded box. The words say what it is, the colour only helps.
- **Page card, link card:** rounded, on the surface colour; inside a card on the ground. Every word is a stranger's: text only.
- **Tables** (`.table-records`): below 700px each row becomes a record, each cell with its column's name.
- **Admin lists** (`.admin-split`): list and open item side by side, one at a time on phones.
- **The editor's window:** native `<dialog>`; one can drag it larger, and the text grows with it.
- **Icons:** Lucide, 20px, line 1.9 (`Icon.svelte`). Always with words, or with a name for screen readers.

## What must hold on every page

1. It works without JavaScript: read, switch views and colours, write, follow, moderate.
2. New posts come in on top and nothing one reads jumps or closes.
3. `{@html}` only in `PostBody.svelte`. Names, sites and cards of strangers are text.
4. Focus is always visible. Everything is reachable by keyboard, in the order one sees.
5. Colour is never the only sign.
6. No sideways scrolling of the page at 375px, with long names and addresses too.
7. `prefers-reduced-motion` ends all movement. There is hardly any.
8. Preview cards that core draws (`core/src/cards/draw.ts`) have their own colours and letters.
