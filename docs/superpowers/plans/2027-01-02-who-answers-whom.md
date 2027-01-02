# Who answers whom (2027-01-02)

Approved by rmdes at 16:26, as drawn on the page "Who answers whom". Six points:

1. "Replying to @": everybody on another site has no handle here. Name and place instead, at the reply, not above the first post.
2. Answers from websites, Mastodon and Bluesky were loaded only from the opened post down. Now for the whole conversation.
3. Profiles and lists: a reply has a small card of what it answers, and what began the conversation.
4. A page RSC does not have: the name the feed gives (`feedTitle`), and what the page says of itself, read once as a link card.
5. For you, Interactions and Other networks: conversation, own post, answer, in that order.
6. Feeds: `feedUrl` and `feedTitle` of `source:inReplyTo` are written, `feedTitle` is read; no line break before a text; `in-reply-to` on a page is an `h-cite` with author and words.

Migration 57 only queues link cards: of remote replies whose answered post is missing.

Not in this step: reading `source:comments`, so that a conversation is the same on every site.
