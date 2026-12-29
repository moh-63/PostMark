# PostMark web app pages

Agreed 13 Dec 2026, based on the proposal's requirements (FR1–FR12), the stack decisions in STACK.md (plain HTML/JS, no framework; the map is a three.js globe since 21 Dec 2026, it was Leaflet before) and the v1 wireframes.

Every page is a plain `.html` file in `frontend/` with its own small script. All pages share `css/tokens.css`. Everything except the landing page, sign-in page and shared page requires login.

## Pages (build these)

| # | Page | File | What it does | Requirements | Figma frames |
|---|---|---|---|---|---|
| 1 | Landing | `index.html` | Explains PostMark in one screen, with Sign in and Create account buttons | (demo, README GIF) | [desktop](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=29-1121) · [mobile](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=33-1790) |
| 2 | Sign in / Create account | `login.html` | Log in, register and confirm an email code (Cognito), in one page with a toggle | FR1 | [desktop](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=29-1279) · [mobile](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=33-1883) |
| 3 | My trips | `trips.html` | Home after login (the Map tab). Trip list beside a map of all your photos; picking a trip zooms the map to its pins. New trip (name only: a trip's dates run from its earliest photo to its latest, decided 21 Dec 2026), and a menu per trip to rename, make a recap or delete. Empty state: "Your first trip starts here" | FR2, FR8, FR10 | [desktop](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=29-1299) · [mobile](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=29-1606) |
| 4 | Trip | `trip.html?id=…` | One trip as a journal: cover with stats and a trip map, then photos day by day. On mobile a Timeline / Map toggle switches views. Buttons: Add photos, Share, Make a recap. Clicking a photo opens the photo panel | FR6, FR7, FR8, FR9 | [desktop](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=29-1376) · [mobile](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=33-1907) |
| 5 | Upload | `upload.html?trip=…` | Pick or drag photos into a trip. Shows each photo's status (uploading, processing, done, failed, no GPS) | FR3, FR5 | [desktop](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=29-1429) · [mobile](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=33-1997) |
| 6 | Shared trip | `share.html?t=…` | Public, read-only view of a shared trip. City-level locations only, no notes, no delete buttons | FR9 | [desktop](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=30-1562) · [mobile](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=34-1947) |
| 7 | Account | `account.html` | Email, sign out, and "Delete my account and all my data" with a confirm step | FR1, FR10 | [desktop](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=30-1718) · [mobile](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=34-1989) |
| 8 | Not found / error | `404.html` | A friendly error with a link back to My trips | (usability) | [desktop](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=30-1828) · [mobile](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=34-2047) |
| 9 | Recap | `recap.html?trip=…` | A shareable recap card for a trip in 9:16 (story) and square (feed) formats, with the postmark stamp, the stats (cities, countries, photos) and a photo grid. Has a Download image button. Build it last, after the core pipeline and map work | FR11 | [desktop](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=31-1710) · [mobile](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=34-2075) |

Extra state frames: Trip with the photo panel open, [desktop](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=29-1556) · [mobile, postcard back with note](https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ/?node-id=34-2182); My trips desktop also shows the trip menu open.

All frames live on the Figma page "Pages · desktop + mobile (Court Green)", one row per page, desktop on the left and mobile on the right.

## Not separate pages (they are panels inside the Trip page)

- **Photo detail:** a side panel on desktop and a bottom sheet on mobile. It shows the photo, place, date and a Delete button (FR10). The "flip" to the postcard back for the journal note (FR12, optional) lives here too. It is a panel rather than a page so the map stays visible and the user keeps their place.
- **Share dialog:** creates the link and sets the privacy level (FR9).


Decided by Moh on 13 Dec 2026: build the 8 core pages plus the recap page.

Built in PR 4 (14 Dec 2026): landing, sign in, my trips, trip (with photo panel), upload, account, 404. Shared trip and recap are stretch goals (PR 7) because the API has no sharing yet. Left out of the built pages until the API supports them: search, camera details, "move pin", journal notes and display name.

## Navigation

- Desktop app bar: wordmark (→ My trips), My trips, Upload, Account.
- Mobile tab bar: Trips, Map (last opened trip), Upload, Account.
- Typical journey: Landing → Sign in → My trips → New trip → Upload → Trip (map) → Photo panel → Share.
