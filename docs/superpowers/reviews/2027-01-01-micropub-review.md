# Micropub in RSC against the standard, Indiekit and Idno 2 (2027-01-01)

Code: `core/src/apps/micropub.ts`, `login-routes.ts` at `69a7daea`. Standard: [W3C Micropub](https://www.w3.org/TR/micropub/), its list of
features (2.2.6), and the [extensions](https://indieweb.org/Micropub-extensions). Compared with Indiekit `8f7b76f` (its `endpoint-micropub` and
`endpoint-media`) and [Idno](https://github.com/idno/idno) 2.0-rc1 and `dev` `4c74956`. Every answer of RSC below is from a real request to its code; the other two
were read, not run.

## The 32 features of the standard

| | |
|---|---|
| Done (26) | finding the endpoint, key in header or form, rights, form, JSON, several values, files, photos by address, alt text, unknown properties, 201 with Location, replace, add, remove (value and property), 204, delete (form and JSON), media endpoint and its address in a post, `config`, `syndicate-to`, `source` whole and in parts |
| Partly (1) | nested objects: the page of a reply or like, and the place of an event; a check-in is ignored |
| Other ways of answering, not needed (3) | 202, 200 after an update, 201 when an update moves a post |
| Left out, the standard allows it (2) | undelete, by form and JSON |

Of the stable extensions: `post-types`, the list of posts, `limit`, and `category` (but empty). `post-status` and `visibility` are refused if they ask for
more than a public post. `mp-slug` and `mp-destination` are ignored.

## Faults

What the app gets, and what becomes of the post:

1. **Pictures inside an article.** In HTML they are dropped (201). In markdown the address stays, but an uploaded picture has no public address
   until it is a `photo` of a post: the post shows a broken picture, and the upload is deleted after a day. The standard has this very example (4.1.4).
2. **HTML loses headings, quotes, code and tables** (201). `markdownOf` keeps paragraphs, lists, links, bold and italic.
3. **Video and audio files in a form are ignored** (201, only the words are posted).
4. **`published` in the past is ignored** (201, dated now). The standard names it for writing offline. A date in the future is refused.
5. **An update that says nothing is a success** (204): without replace, add and delete, which the standard demands, or sent as a form. Likewise one that changes only
   `published` or `syndication`.
6. **The same like again gets 200**; the standard knows only 201 and 202 for a create.
7. **The page that allows an app does not name rights RSC does not know** (`draft`, `read`). The standard: the server MUST show every scope asked for.
8. **`q=category` is always empty**, from before there were tags.
9. **`q=source` leaves out `syndication`** (the addresses of the copies), and the list ends at the 50 newest posts: nothing leads to older ones.

Also dropped without a word: `location` outside events, `syndication` sent with a post, `checkin`, a second `in-reply-to`. `insufficient_scope` does not say which scope.

**Repaired the same day,** all nine. For 4, decided by rmdes: the post keeps its date and stands there in the timeline; For you shows it when it came. For 1: an upload in the text becomes a picture of the post, below it; a picture from elsewhere stays
in the text. For 5: an update with something RSC knows and something it does not is still done in part. An independent review of the repair found ten more
faults, most in the new HTML reader (`core/src/apps/markdown.ts`); they are repaired too, with tests.

## The others

| | RSC | Indiekit | Idno 2 |
|---|---|---|---|
| Change a post | yes | yes | no |
| Undelete | no | yes | no |
| `q=source` | yes | yes | no (200 with an empty body) |
| Alt text | yes | yes | dropped |
| Video, audio | address only, as a link | yes | yes |
| `published` | ignored | yes | yes |
| Drafts | refused | yes | `post-status` is not read: published |
| `syndication` | ignored | yes | yes |
| Check-in, location | events only | location | check-ins |
| `post-types` | yes | yes | no |
| More than one page of posts | no | yes | no list |
| Tags | hashtags in the text | categories | hashtags in the text |

Seen in Indiekit on the way, run with its own `lib/update.js`: an update that adds two properties adds only the first (`addProperties` returns inside its loop), and
`deleteEntries` stops at the first property the post does not have.
