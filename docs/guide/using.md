# Use an RSC site

RSC is a timeline of short posts. It shows what people write on the site next to posts from any
feed you follow.

## Guest or member

You can post without an account, if the site allows guests. A guest account is tied to your
browser and is deleted after a week without use, unless the site chose another period.

To register:

1. Choose **Register** and enter an email address and a password.
2. Open the link in the mail you receive.
3. **Log in**, in the same browser. Your guest posts and follows come along.

You can also log in without a password: *Email me a login link*.

On most sites an admin approves new people once. Until then only you see your posts, and you
cannot add feeds.

## Read

| Tab | Shows |
|---|---|
| **local** | Posts written on this site |
| **federated** | Posts from connected RSC sites |
| **following** | You, and the people and feeds you follow |
| **explore** | Everything |

The site may have renamed them. New posts appear without reloading.

### Link cards

Below a post that points to a web page, RSC can show a card with the picture and first words of that
page. A short post with a title shows its own page, a post without a title the first page it links to.
RSC reads the page once, usually within a few minutes, and shows the card when you next load the
timeline. Not every page gives enough for a card, and posts by guests get none. RSC leaves out what says
nothing: words that are in the post already, a site's slogan or logo, and pictures that are nearly one colour.

- **You do not want to see them:** turn off **Show link cards** under **Settings**.
- **You do not want one below your own post:** open the post and press **Remove card**. It stays
  away, also after an edit.

## Post

Press **New post**. Posts are written in Markdown. Type `/` for formatting, `:` for emoji and `@`
to mention someone. You cannot upload files; show an image with its address:
`![description](https://example.com/photo.jpg)`. An unfinished post stays in your browser as a
draft.

Under your own posts are **Edit** and **Remove**. Everyone can see earlier versions of an edited
post, so remove a post if something in it should not be seen.

## Follow

- **A person here:** open the menu under your name, then *Your lens* and *Following & followers*.
  Enter their name under *Follow someone*.
- **A website or a feed:** open *Subscribe to a feed* next to the timeline and enter an address, such
  as `example.com` or `https://example.com/feed.xml`. If it is a feed, you are subscribed at once.
  If it is a website, RSC lists its feeds: tick the ones you want. If RSC cannot read the address,
  it says why. First posts arrive within a few minutes.
- **Many feeds:** *Import OPML* on your following page takes the export of another feed reader.

A feed that stopped bringing posts shows *not working* on your following page. Open it to read why,
and use *Find the feed again*: RSC tries the address and looks for other feeds on the site. If you
choose another feed, it takes the place of the old one, whose posts may go.

What you follow is public, and so is its OPML file.

## Conversations

**Reply** opens the whole conversation. **for you** lists replies to your posts and posts that
mention you, with the number of new ones.

You can mention members of this site, and of RSC sites that are connected both ways. A post can
mention 10 people.

### Reply to any web page

You can also answer a page that is not on RSC, such as a blog post. You need a registered account.

1. Choose **Reply to a web page**, below the button *New post* or in the menu on a phone.
2. Enter the address of the page and press **Read the page**.
3. RSC shows a card: the title or first words of the page, its author and a picture, as far as the
   page gives them. Write your reply and press **Publish reply**.

The card stands above your reply for everyone. RSC reads the page once, so the card does not change
when the page does. If the page cannot be read, you can still reply; then only its address is shown.
If RSC already has that page as a post, you arrive at the post and reply there.

If the page's site takes webmentions, RSC tells it about your reply. You cannot change the address
later. Remove the reply and write a new one instead.

**From your browser:** drag *Reply on RSC*, on the same page, to your bookmarks bar. Click it on any
page to reply to that page.

## Your profile

Under **Settings** you can add a picture, a bio and up to 10 links, or import them from your own
website. All of it is public.

A link gets a **verified** mark if that page links back to your profile. *Settings* shows the line to
put there. Save your profile again afterwards.

Your username is part of your addresses. If you change it, the old addresses forward to the new
ones, and nobody else can take your old name. RSC keeps your first 10 old names this way.

## Take your posts elsewhere

Everything is also a feed, for any feed reader:

| Feed | Address |
|---|---|
| One person | `/users/<name>/feed.xml` or `/users/<name>/feed.json` |
| Everyone on the site | `/users/rss.xml` |
| What a person follows | `/users/<name>/following.opml` |

For scripts there are API keys, at the bottom of **Settings**. See
[API.md](../superpowers/documentation/API.md).

## Responses from other websites

If you have a website that sends webmentions, you can answer posts from there. Answers to your
own posts are under **Responses** in the menu. The first one from each sender waits until you
approve it.

## Leave

There is no button to delete your account. Ask an admin of the site.
