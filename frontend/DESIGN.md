# PostMark design system

Version 1 · Court Green · chosen 13 Dec 2026

PostMark turns a camera roll into a travel journal: photos are placed on a map from their EXIF data and kept as postcards. The design is based on the v1 wireframes (Figma: https://www.figma.com/design/eGaW4k012ZygYbHAgMwyjQ, page "v1 · Wireframes (Court Green)"). It borrows a feel for Riviera travel posters, without copying them. The palette is Court Green: ivory paper, a deep tennis-court green for every action, and clay red kept for stamps and postmarks.

Code uses the CSS variables in `tokens.css`. Pages never use raw hex values. The earlier v2 "Quaderno" direction is archived in `archive-v2/`.

## 1. Color

There is one primary color, green, and one accent, clay. Each color has one job.

The site is always light: there is no dark palette (decided 20 Dec 2026), so it looks the same as the Figma design on every device.

| Token | Value | Role |
|---|---|---|
| `--paper` | #F3EEE2 | Page background (ivory paper) |
| `--paper-deep` | #E6DFCC | Alternate sections, side panel, footer strip |
| `--shell` | #FBF8F1 | Cards, inputs, postcard faces, sheets |
| `--ink` | #1D1B17 | Body text, headings, 1.5px borders |
| `--ink-soft` | #5F584D | Secondary text, captions, metadata |
| `--line` | #D3C9B3 | Hairlines, dividers, input borders at rest |
| `--primary` | #1E4634 | Court green: primary buttons, links, active nav, selected pin, italic accent word |
| `--primary-deep` | #12301F | Hover/pressed primary, photo shadow, band sections |
| `--map` | #D5E0D3 | Map land tint, info backgrounds |
| `--accent` | #A6482A | Clay: stamps, postmark dates, "new" markers, and the pins on the globe. Never a button |
| `--secondary` | #E2C98F | Secondary button fill (straw), highlights |
| `--success` | #2E6A43 | Upload done, saved |
| `--warning` | #8F5E10 | No GPS in photo, partial upload |
| `--error` | #A8322A | Failed upload, form errors |

Contrast:
- ink on paper: 14.9:1
- ink-soft on paper: 6.1:1
- shell text on a primary button: 10.0:1
- ink on a secondary button: 10.6:1
- accent on paper: 5.1:1
- primary links on paper: 9.2:1

All are AA or better.

Rules:
- Green is the only interactive color. If something is green, it can be clicked or it is selected.
- Clay appears at most once per view, on a stamp, postmark or date mark. It is never used for actions, so it never competes with green.
- Exception (decided 21 Dec 2026): the pins on the globe are clay, like postmarks on the map. They are the only clickable clay, and they never sit next to a green button.
- Straw is only for the secondary button and the highlight band on the landing page.
- No gradients and no glass. Photos carry the color.

## 2. Typography

| Role | Family | Use |
|---|---|---|
| Display | Fraunces (variable, opsz 9–144, weights 600–700) | Headings, postcard titles. One accent word per heading in italic, colored `--primary` |
| Body / UI | Karla 400/500/700 | Text, buttons, forms, nav |
| Data | IBM Plex Mono 500 | Coordinates, dates, counts, EXIF, labels on stamps |

| Token | Size / line height | Tracking | Use |
|---|---|---|
| display | 72/68 (mobile 44/44) | −1 | Landing hero only |
| h1 | 48/52 (mobile 34/38) | −0.5 | Page titles |
| h2 | 32/38 (mobile 26/32) | 0 | Section titles |
| h3 | 22/28 | 0 | Card and panel titles |
| body-lg | 18/30 | 0 | Lead paragraphs |
| body | 16/26 | 0 | Default text |
| small | 14/22 | 0 | Captions, helper text |
| label | 12/16, caps | +1.5 | Eyebrows, nav, tags (Karla 700) |
| mono | 12/16, caps | +1 | Data (Plex Mono) |

Keep text columns at 680px max (about 65 characters).

## 3. Spacing and layout

- Scale (8-based): 4, 8, 12, 16, 24, 32, 48, 64, 96, 120.
- Section padding: 120 on desktop, 64 on mobile.
- Content width: 1200. Text column: 680.
- App bar: 72 high. Map side panel: 400 wide.
- Mobile tab bar: 64 plus the safe area.
- Grid: 12 columns with 24 gutters on desktop, 4 columns with 16 gutters on mobile, 20 side margins.
- Breakpoints: 600, 900, 1200.

## 4. Shape and depth

- Radius:
  - `--radius-pill` (999): buttons, nav chips, tabs.
  - `--radius-md` (8): cards, inputs, panels.
  - `--radius-sm` (4): photo mats.
  - Round: pins and avatars.
- Borders: 1.5px `--ink` on cards and buttons. 1px `--line` for dividers.
- Shadows are hard offsets with no blur, like a printed card lifted off the page:
  - `--shadow-sm` is 3px 3px 0 ink (buttons, chips).
  - `--shadow-md` is 6px 6px 0 ink (cards, the open panel).
  - `--shadow-photo` is 10px 10px 0 primary-deep (hero and postcard photos only).
- Hovering a button lifts it 2px up and left and grows its shadow to `--shadow-lift` (5px), like a card lifted off the page. Its colour does not change. Keyboard focus gets the same lift. (Changed 14 Dec: hover used to darken primary buttons to near-black.)
- Pressing a button removes its shadow and moves it 3px down and right.
- Quiet buttons have no card to lift: on hover they turn green and underline.
- Header links show an outlined pill with `--shadow-sm` on hover, the same shape as the filled active state.
- Tilt: postcards can rotate ±1.5° on marketing pages only. Inside the app nothing is tilted, so the map and lists stay easy to scan.

## 5. Components

- **Buttons:**
  - Primary: green fill with shell text.
  - Secondary: straw fill with ink text.
  - Quiet: text only, underlined on hover.
  - All buttons are 48px high (40px small) and pill-shaped, with a 1.5px ink border and shadow-sm.
  - Focus: 3px `--primary` outline at 3px offset.
  - Disabled: 40% opacity and no shadow.
- **Links:** `--primary` with an underline 1px and 3px offset. Hover makes the underline 2px.
- **Inputs:**
  - Shell fill, 1.5px `--line` border, radius-md, 48px high.
  - Focus: the border turns `--primary`.
  - Error: the border turns `--error`, with a message below in small text.
- **Postcard:**
  - Shell card with a 12px mat, photo radius-sm, and a title in Fraunces h3.
  - Mono line with place and date.
  - A stamp in the top right corner.
- **Stamp:** a perforated square (`--accent` outline, mono text: city code and date). Used once per postcard and on the trip header, nowhere else.
- **Airmail stripe:** a 6px diagonal band in green and clay. It appears only at the top of the footer and on the upload sheet.
- **Globe:** a white sphere with grey ocean (#ECEFF3) and thin grey vector borders, soft light and a faint rim. No country names, no terrain, no earth tones. It spins slowly until you drag it or pick a trip.
- **Globe pin:**
  - A 14px clay dot with a 2px shell ring and a slow clay pulse ring (no pulse with reduced motion).
  - Same size on screen at every zoom. Near the horizon it fades and shrinks; behind the globe it is hidden and cannot be clicked.
  - Nearby cities merge into a 28px cluster with a mono count; zooming in splits them.
  - Hover shows a pill with the city and photo count; a click on My trips opens a postcard card (city, count, thumbnail, "Open trip").
  - Pins outside the selected trip fade back instead of changing colour.
  - The same pins are always listed next to the globe for keyboard and screen-reader users.
- **Dropzone:** a dashed 1.5px `--ink-soft` border, radius-md, a camera icon and one line of text. When dragging over it, the border turns `--primary` and the fill turns `--map`.
- **Navigation:**
  - Desktop: the app bar has the wordmark on the left and label-style links.
  - Mobile: the tab bar has Map, Trips, Upload and Profile. The active tab is green.

**States:**
- Loading: skeleton blocks in `--paper-deep`, and a "developing" fade on photos.
- Empty: one line in Fraunces italic plus one primary action.
- Error: an `--error` line with a retry action.
- No GPS: a `--warning` chip saying "Place it on the map".

## 6. Imagery and icons

- Photos are the user's own and are shown uncropped on the detail page, matted on cards.
- Icons: Lucide, 1.5px stroke, 20/24px, colored `--ink`. They are never emoji.
- Map: the 3D globe (see Components). There are no map tiles.
- Texture: an optional paper grain at 4% opacity on `--paper` only. It never sits behind text in panels.

## 7. Motion and accessibility

- Durations: 120ms for micro interactions, 240ms for panels, with `cubic-bezier(.2,.7,.2,1)`. Postcards "drop" in with a translate and fade.
- `prefers-reduced-motion` turns off tilts, drops and the photo fade.
- Touch targets are at least 44px. Every image needs alt text, which defaults to the place and date.
- Contrast: AA minimum, checked above. Color is never the only signal: status chips also have an icon and text.
