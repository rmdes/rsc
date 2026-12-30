# A new interface: posts, views, kinds and colours, with Micropub underneath

rev 3, 2026-12-31: Micropub is how every post is made (sections 5 and 6). Rev 2 folded in a review against the code. Agreed with rmdes in talk on 30 and 31 December; waits for approval in writing.
Prototype: `ui-prototype-2026-12-31/index.html` (views, colours) and `kinds.html` (kinds of posts). They decide how things look; this
text decides how they behave.

**Why.** Today a post says its source four times and shows it as "remote" in three ways; its text can be a quarter of its height. The look
came from nobody's choice. And RSC only knows notes and replies, while people on the IndieWeb also like, repost, bookmark and more.

A like is not a tick in RSC. It is a post about a link, which belongs on its author's own site if they have one. So kinds and actions are built
on Micropub from the start.

## 1. A post answers three questions

**Who?** A person or a feed. A person is a member here, a member of a connected RSC site, or a website that a member has proven to be theirs
(verified link on the profile). Everything else is a feed.

| | Person | Feed |
|---|---|---|
| Picture | round: photo, else a letter | square: the feed's logo, else a letter |
| Name | name and `@handle`, or name and "on site.example" | the feed's name |
| Text | in the text face, a little larger | headline in the serif face |

No LOCAL or REMOTE, no coloured line, no second name. The address of the original is behind the headline or the time, and in "…".

**What kind?** Section 4. **What comes with it?** Text, links, pictures, sound, video: as today.

Core tells web who it is: `who: 'person' | 'feed'`, with name, handle, site and picture. Web never guesses.

- **Member of a connected site:** decided by the address of the feed, which belongs to that site. The list of its people only adds the photo and the
  name; while it is missing, the letter stands there.
- **Proven website:** the member's verified link is the front page of the same host as the feed. If two members have proven the same
  site, or its feed names several authors, it is a feed. A verified page on somebody else's host, such as github.com, proves nothing about that host.

**Logos** are new: the picture a feed names (`image` in RSS, `logo` or `icon` in Atom, `icon` or `favicon` in JSON Feed). RSC keeps the
address and the browser loads it, as with pictures in posts and link cards. No logo, or one that does not load: the letter.

## 2. The views

| View | Shows | Width |
|---|---|---|
| List | one line: picture, name, headline or first line, time. It unfolds in place | full |
| Cards | picture beside headline and up to four lines | two beside each other |
| Rich cards | large picture, headline, three lines; without a picture the words in large type | two |
| Shortened | the post, cut after some lines, "Show all" | one column |
| Full | everything | one column |

- They apply to local, federated, following, explore, For you, and the pages of a member and of a feed. A conversation is always full.
- **Each tab remembers its own**, in a cookie, because the server draws the page: no flicker, and it works without JavaScript (the
  buttons are a form). The pages of members and feeds share one choice.
- First choice: explore a list, federated cards, local full, following and For you shortened.
- **The whole post is always in the page,** whatever the view: other sites read the timeline as a feed, and visitors begin with a list. A list row
  unfolds as a native `<details>`, also without JavaScript; Shortened is cut by the stylesheet, and "Show all" without JavaScript leads to the post.
- In For you, answers from other websites and networks have no page here. They take part in the views like a post of a person.
- New posts still come in at the top while the page is open, in every view.

## 3. Around the posts

- **Header:** RSC, the tabs, New post, the account's picture. Its menu gets light, dark or auto, and the colours.
- **No side columns.** "Add a feed" stands beside the views. Connected sites and "All posts as a feed" go to the foot of the page. The
  heading above the timeline goes: the tab says it already. The administrators' own texts for tabs stay, as the tab's description.
- Waiting posts, notices and errors keep their place above the timeline.
- Settings, admin, login and the other pages get the new letters, colours, corners and buttons. Their layout does not change here.

**Colours.** Five palettes, each light and dark: RSC, Solarized, Nord, Gruvbox, Catppuccin (`skins.json`, all text at least 4.5:1). Only
colours change. A reader's choice is a cookie; the site's default is an admin setting. A small script carries the old light or dark choice into the cookie once.

**Letters:** Atkinson Hyperlegible Next for all, Newsreader for headlines of feeds and articles. `MASTER.md` is written anew with this:
one scale of seven sizes, soft corners, no thick rules, no capitals as labels.

## 4. Kinds

Note, article, photo, video, recording, reply, like, repost, bookmark, RSVP, event, song. The mark and a sentence say which ("Ricardo liked");
a note has none. Like, bookmark, RSVP and song are small; a repost shows its page large; photo and video stand above the words.

- **One place decides the kind** of any post. The first that fits: RSVP, reply, repost, like, bookmark, song, event, video, recording, photo, article (it has a
  title of its own), note.
- **The kind and the address it is about are stored with the post,** not with its link card: they stay when cards are switched off, and for old posts.
- **How RSC learns it:** from the member who made the post; from the entry in the feed, where a link carries the microformats class (`u-like-of`,
  `u-repost-of`, `u-bookmark-of`); else from the post's own page, as link cards do today. RSC writes that class into its own feeds, so two RSC sites
  understand each other at once.
- **What it is about** is drawn from the post itself if RSC has it, always as it is now; hidden, blocked or deleted: "a post that is no longer here". A page
  elsewhere has its card.
- What is not recognised is an ordinary post.
- On its page and in the timeline a post carries the microformats of its kind.
- RSVP, event and song come last (step 6): today nothing reads them.

## 5. The action bar

Reply · Repost · Quote · Like · Bookmark · "…", on every post, a person's or a feed's.

- **Each is a post of your own**, with its address and in your feed. RSC tells the other site by webmention, as it does for replies.
- **Like, repost and bookmark** happen at once. Pressing again takes it back: that post is deleted, and the other site is told.
- **Reply and Quote** open the editor in place, with the boxes "Also post to": your own site, Mastodon, Bluesky. A quote is a post with your words and the
  other post's card.
- **Like, repost and bookmark** have one box, your own site, and follow your last choice. The first press asks once: "Also on ann.example?".
  It can be changed in "…" and in the settings. Mastodon and Bluesky get none of the three.
- **"…"** holds: open the original, copy the link, the author's Edit and Remove, the admin's Remove or Hide. A like, repost or bookmark
  without words has no Edit.
- The label of the bookmark reads "Bookmark (public)": people from other places expect it to be private.

**Where they appear**

| | Following, and the member's page | Local, Federated, Explore, the site's own feed |
|---|---|---|
| Repost, quote | yes | yes |
| Like, bookmark | yes | only with words of their own |

The same holds for those from feeds. In a member's own feed they do not count towards its 50 entries; the newest 50 of them come in addition. One that is
taken back leaves the same removal notice as any deleted post, among those 50: it is how connected sites learn of it.

**They are never part of a conversation:** no reply, no reply count, nothing in For you.

**The numbers** stand at Reply (as today), Repost and Like. They count members here, connected sites, other websites, and for posts written here what came
back from Mastodon and Bluesky. One person's like of one post counts once, however many ways it arrives: the address of the like decides. What
is blocked, hidden, removed or waits for approval does not count. A post and its copy on the member's own site are one. Everybody sees the same numbers; they change on reload, not live. One query for
a page of posts, and one more for what the reader has pressed. This amends the invariant in `CLAUDE.md` that keeps webmentions and networks apart: their
moderation stays apart, only these numbers add them up.

**Who may:** registered, approved members. A guest is led to register, a visitor to log in, and somebody who waits reads that this comes with the approval.
Replying stays as it is. They are posts, so the limit for posts holds; they get none of their own.

**A post that is only a like, repost or bookmark:** the bar, Reply too, acts on what it is about. With words of its own it is a post like any other.
A post without an address of its own cannot be liked, reposted or bookmarked.

## 6. Micropub underneath

**One way to make a post.** Core has one function that makes, changes and deletes posts, and it takes what Micropub says: an `h-entry` with
`content`, `name`, `photo`, `in-reply-to`, `like-of`, `repost-of`, `bookmark-of`, `quotation-of`, later `rsvp`. RSC's editor and buttons use it from inside,
without going over the network to itself; the API and the Micropub server for other apps use the same one. Properties it does not know are ignored.

**Your own site as a target (RSC as a Micropub client).**

- In Settings → Other networks stands "Your website", for a website that is verified on the profile and names a Micropub address. Connecting asks that
  site for the right to create, change and delete posts and to upload pictures, with the same IndieAuth login RSC has already.
- The access key is kept as those of Mastodon and Bluesky: sealed, opened only by the member's browser.
- It is a third box, named by its domain, for every post and every action, on RSC posts and on any address from outside.
- Sent as what it is: a like as `like-of`, a reply as `in-reply-to`, pictures through the site's media address, the text as Markdown. A target that is an RSC post is
  named by its address on RSC, so the site links to it.
- **The post is made on RSC and shows at once.** The site often answers "accepted" and builds the page a little later: RSC shows "Also on
  ann.example" when the page is there. Trying again, changing, deleting, "Not posted to …" work as for the other two.
- RSC never asks the site to post on to other networks: the boxes here decide.

**Nothing twice.**

- *The site's feed.* When an entry of that site has exactly the address the site gave RSC for a member's post, it is the same post. It stays a post of its
  own in the database; only a timeline in which the RSC post stands leaves the entry out. Whoever follows only the site still gets it, and if the RSC post
  is deleted, the entry is everywhere again. No other link, title or text ever counts as the same.
- *Webmentions.* With the site ticked, the site tells the others and RSC stays silent. RSC tells them itself only if the site has refused, or could
  not be reached after the last try. A webmention that comes in from that same address to a post here is recognised and not shown again.

**Other apps (RSC as a Micropub server)** come in the last step and have their own design: the login "Allow Plume to post as @ann?", which kinds and what
the app may do, pictures, and the member's targets as `syndicate-to`: the site, Mastodon, Bluesky.

## 7. In steps

Each can go live by itself and has its own plan.

1. **One post in the code.** Today nine places write it out by hand. After it one component draws them all. The microformats, which
   differ on purpose, are a parameter. The few visible differences between the places are settled the way the timeline does it, and listed in the plan.
2. **The new look:** person and feed, the views, header and footer, letters, corners, colours in light and dark, the palettes, `MASTER.md`.
3. **Kinds,** on the one function: recognise, store and show like, repost, bookmark, reply, photo, video, recording and article, also between two RSC sites.
4. **The action bar** and its numbers.
5. **Your own site** as a target.
6. **Micropub for other apps,** with RSVP, event and song.

## 8. What must not break

Everything without JavaScript · one main `h-entry` on a post's page, one `h-feed` on a timeline · the one gate for strangers' HTML
(`PostBody`) · live updates · 44px to touch, the keyboard, 4.5:1 · 375px wide without scrolling sideways · mentions' cards · held posts ·
the moderation of webmentions, and of answers from Mastodon and Bluesky, separate as it is.

## 9. Not included

Private bookmarks · lists or folders · other layouts or letters as a skin · sorting by popularity · checkins, reviews and the rarer kinds ·
making events, RSVPs or songs in RSC itself, and storing their details for posts made here (step 6) ·
news of likes in For you.

## 10. Checks

- Step 1: every page before and after, compared by computed style and by its microformats.
- Step 3: two RSC sites with the same like by feed and by webmention, in either order, taken back, blocked and hidden.
- A test for each rule in sections 1, 2, 4, 5 and 6; both themes measured; Chrome with and without JavaScript, on a phone and a desktop.
- Before step 4 goes live: a like, repost and bookmark between the two RSC sites, and back again.
- Before step 5 goes live, with a real Indiekit: each kind made, changed and deleted; the site's feed subscribed on the same RSC; one webmention only
  at the other end; the site down.
- Step 6: micropub.rocks, and Plume.
