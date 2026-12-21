# Bug 009: trackpad zoom did nothing on a still globe until the next drag

| | |
|---|---|
| Date | 21 Dec 2026 |
| Found during | Trying the new globe on a laptop, the day it went live |
| Severity | Medium: zooming with a trackpad or mouse wheel seemed broken whenever the globe was not spinning (on the Trip page, or with a trip selected) |
| Status | Fixed (PR `globe-fixes`), with a regression check that fails on the old code |

## What happened

On a laptop, a two-finger trackpad zoom over the globe did nothing. The zoom
appeared only after a small drag of the globe, all at once. Pinch zoom on a
phone worked.

## Background: the globe stops drawing when nothing moves

To save battery, the globe's frame loop stops when nothing changes (no
rotation, no fly-to, no drag), and restarts when something happens. One of the
restart signals is OrbitControls' `change` event, which it emits whenever it
moves the camera.

## Root cause

The `change` listener only restarted the loop. It deliberately did not mark
the frame as "needs drawing", to avoid an endless loop: `tick()` itself calls
`controls.update()`, which also emits `change`.

But OrbitControls' wheel handler calls `update()` **itself**, inside the wheel
event. So for a wheel or trackpad zoom:

1. The wheel handler moved the camera and emitted `change`.
2. The listener restarted the loop, without asking for a redraw.
3. The loop's next frame called `controls.update()`: nothing left to move,
   because the camera had already moved, so nothing was drawn.
4. With nothing moving, the loop stopped again.

The camera had zoomed, but the picture was never redrawn. A drag then drew a
frame and showed the zoom all at once. Pinch zoom on phones went through a
different path that happened to draw.

### Two wrong turns on the way

- **The first diagnosis was wrong.** Reading only the first lines of
  OrbitControls' wheel handler suggested it never called `update()`, and a
  fix was written for that. Reading the whole handler showed the call at the
  end.
- **The first regression test proved nothing.** It compared screenshots
  before and after a wheel event, and it passed with and without the fix. The
  pins' pulse ring is a CSS animation, and headless Chrome's screenshots of a
  WebGL canvas are not pixel-stable even when nothing is drawn, so the
  screenshots always differed. The second version counted animation frames;
  it also passed without the fix, because the loop *ran* (2 frames). It just
  did not *draw*.

## Fix

The `change` listener now marks the frame for drawing:

```js
controls.addEventListener("change", wake); // wake = "draw a frame" + start the loop
```

This cannot keep the loop running forever: OrbitControls emits `change` only
when the camera really moved, so once it is still there is no event, no
redraw, and the loop stops.

## Regression check

The browser test now counts **WebGL draw calls** (it wraps `drawArrays` and
`drawElements` before the page loads), which is what the user actually sees:

- **Control:** a still globe makes 0 draw calls in 0.8 s.
- **The check:** a wheel event over the still globe produces draw calls within
  0.8 s, with no drag.

Verified both ways: on the code that was live, the check **fails** (0 draw
calls); with the fix it **passes** (4 draw calls). The full browser test passes
34/34.

## What I learned

- Read the whole function before diagnosing it. Half a function supported a
  wrong theory.
- A test is only proof if it fails without the fix. Check that every time.
  Here, two plausible-looking tests passed on broken code.
- Measure the thing the user sees. "The loop ran" was not "the screen
  changed"; draw calls are much closer to it.
- Optimisations that skip work need a test for the case where the work is
  needed. "Stop drawing when idle" was right, but it needed an explicit
  "and draw again when the camera moves" check.
