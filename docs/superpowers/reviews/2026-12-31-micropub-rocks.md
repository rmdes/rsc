# micropub.rocks against RSC (2026-12-31)

All 36 server tests of [micropub.rocks](https://github.com/aaronpk/micropub.rocks), run from its source against a local RSC. Pictures came
from a pretended https site. Not run on a live site.

| | Tests |
|---|---|
| Pass (21) | 100, 104, 200, 202, 203, 205, 206, 300, 301, 400, 405, 500, 501, 600, 601, 800 to 805 |
| RSC has no categories (9) | 101, 107, 201, 401, 402, 403, 404, 602, 603 |
| An uploaded picture has no public address until a post has it, and is always a JPEG (3) | 700, 701, 702 |
| RSC keeps nothing of a deleted post (2) | 502, 503 |
| A check-in (nested object) is left out (1) | 204 |

Two were faults and are repaired: a key without the needed right was refused with 403, where the standard wants 401 (804), and HTML lost its
bold and italic (202).

Categories and check-ins are left out without a word: the app gets 201, and what somebody wrote there is lost.

**2027-01-01, with tags:** the nine tests about categories pass too, each looked at on the page of its post: 30 of 36.
