# Look after an RSC site

For admins. You are admin if your account's confirmed email address is in the site's
[admin setting](configuration.md). **Admin** is then in the menu under your picture.

## Approve new people

Posts by new members and guests are hidden until you approve the person. You do that once per
person, under **Admin > Review**.

1. Read what they wrote. It is shown as plain text, so nothing from a stranger is loaded.
2. Choose:
   - **Approve** publishes their waiting posts. Later posts appear at once.
   - **Delete** removes the person and their posts.
   - **Delete and ban** also keeps their email address from registering again.

If the person changes their name or posts again while you read, *Approve* is refused and the page
shows what is new.

While they wait, people can have 10 posts waiting. They cannot add feeds. If the site sends mail,
admins get at most one message a day while somebody waits.

*Delete all waiting guests*, at the bottom, clears guest spam in one step.

## Connect other RSC sites

Under **Admin > Instances > Add instance**, enter the feed of the whole site:

```
https://their-site.example/users/rss.xml
```

RSC reads the address first. If it is no feed, nothing is added and the message says why, or names
the feeds of the page.

Its posts then appear for everyone, in the *federated* and *explore* tabs. If the other site adds
yours too, members of both can mention each other.

## One conversation on connected sites

The site where a post was written knows all its answers, also those from websites, Mastodon and Bluesky. Connected RSC sites read them, so the page of a post shows the same conversation everywhere.
Changes arrive within seconds, as posts do: the site pushes them (WebSub). Without that they come when RSC reads the feed again (`RSC_INGEST_CYCLE_MINUTES`). A site with many conversations needs some hours for the first time: RSC asks for at most 60 an hour.

- Each site tells only what its own page of the post shows: nothing that waits, is hidden, removed or blocked. What is removed there goes here too.
- These answers stand only in the conversation, not in timelines or **For you**. To answer one, press its time: it leads to the original.
- Whoever you blocked under **Webmentions**, **Other networks** or **Feeds** does not come in this way. To hide a single answer, press **Hide for everybody** below it. You find it again under
  **Admin > Webmentions**, *Hidden in conversations*.
- A site that you block or revoke is asked no more, and what it told goes. A paused one is not asked, and what is here stays.

## Feeds and instances

**Admin > Feeds** lists what members subscribed to. Each feed and instance has these actions:

| Action | New posts are fetched | Posts already here | Undo |
|---|---|---|---|
| **Pause** | no | stay | Resume |
| **Quarantine** | yes, but hidden | hidden | Allow |
| **Block** | no | hidden | Unblock |
| **Revoke** (instances) | yes | leave the *federated* tab, stay in *explore* | Reconnect |
| **Delete** | no | deleted | none |

- Nobody can subscribe to a blocked address. New subscriptions to a quarantined feed wait until
  you allow it.
- Quarantining or blocking an instance does the same to the feeds of its authors.
- *Delete* shows first how many posts and followers it affects. Without *Also block this address*,
  anybody can add the feed again.

*Technical details* has *Refresh now* and the run history, which says why a feed failed.

## Remove a post

- **A member's post:** press **…** below it, then **Remove**. This cannot be undone. Its copies on Mastodon and Bluesky
  stay: only the member can delete them, and sees them listed in the settings.
- **A post from a feed:** open the feed under **Admin > Feeds**, choose the post under
  *Recent posts*, then **Hide**. *Restore* brings it back.

Both ask for a reason.

## Link cards

RSC reads the pages that posts and feeds point to, and shows picture and first words below the post.
You can switch that off:

- **For the site:** **Admin > Settings**, *Show link cards*. Nothing is read or shown any more. When
  you switch it on again, the cards that were there come back.
- **For a feed or an instance:** open it under **Admin > Feeds** or **Admin > Instances**, *Link cards*.
  An instance's switch covers all its authors.
- **For one post:** open the post and press **Remove card**, then again on the page that opens. This
  cannot be undone.

Switch cards off for private feeds, such as a newsletter with your personal links. RSC's visit can use
up a link that works only once, for example to log in or unsubscribe. The first visits come within a
minute after you add a feed. For a private feed, switch cards off for the site first, add the feed,
switch them off for the feed, and then switch the site on again. See also
[the limits](operate.md#link-cards).

## Pictures in posts

Under **Admin > Settings** you set how many pictures a post may have (4), the largest upload (10 MB) and the
space for each member (200 MB, about 700 pictures). 0 pictures turns them off; those already posted stay.
Guests cannot add any. Pictures of people who wait for approval show only on the review page, and are
published when you approve them. Removing a post deletes its pictures.

## Users

**Admin > Users** finds people by name. You can delete someone, delete and ban them, or remove only
their profile (picture, bio and links).

Deleting takes the person's posts, and feeds that nobody else follows. Members cannot delete
their own account, so they will ask you. Copies of posts on Mastodon and Bluesky stay there, so
ask them to remove those first.

## Stop spam

In order of how much they affect others:

1. **Ban** an address or a whole domain, under **Admin > Bans**. This stops new registrations.
   It does not touch existing accounts; delete those under **Users**.
2. Under **Admin > Settings**, turn off **Guests can post**.
3. Turn off **New accounts can register**.

Keep **New people need approval** on. While it is off, everybody who posts counts as approved, also
after you turn it on again.

Limits that always apply, per 10 minutes: 5 posts per guest, 30 from all guests together and 30
per member.

## Interactions from other websites

People can answer a post from their own website by
[webmention](https://www.w3.org/TR/webmention/). Members decide about interactions with their own
posts. **Admin > Webmentions** covers all of them: a member cannot undo what you decide there. You
can also block a site for everyone or turn interactions off.

This is separate from feeds. Blocking a feed does not block interactions from that site, or the
reverse.

## Answers from Mastodon and Bluesky

[What comes back](using.md#what-comes-back) to the copies of members' posts shows at once, unless the member chose
otherwise. **Admin > Other networks** lists the newest of all members. There, and below a post, you can **Remove** one or
**Block for all**. Your decision overrules the member's. This is separate from webmentions, feeds and
bans: a block in one does nothing in the others.

## The icon on a phone

People can install your site on their phone. Under **Admin > Settings**, below the other settings, you choose the picture for its icon: square, best at 512
pixels or more, at most 10 MB. Phones cut the corners or make it round, so keep what matters in the middle; the page shows both. RSC draws the
picture anew and keeps nothing else of the file. Without one the app has RSC's orange icon.

The name of the app is the site name. A phone that has the app already may keep the old icon and name until it is installed again.

## The about page

**Admin > About page** holds the text of `/about`: what your site is about, who it is for, its rules. It is
all yours, in Markdown. Until you write one, RSC shows a short text that starts with the site description
from **Admin > Settings**. *Go back to RSC's text* deletes yours.

## Site settings

Under **Admin > Settings** you also set the site's name, description and preview image, its
colours for everybody who has not chosen their own, the names of the tabs, how many feeds a member may have (500 by default), and how long posts from feeds are
kept (forever by default).

*API keys*, at the bottom, are for scripts that manage the site. See
[API.md](../superpowers/documentation/API.md#admin).
