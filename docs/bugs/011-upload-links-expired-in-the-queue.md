# Bug 011: most photos of a large upload failed with "S3 said 403"

| | |
|---|---|
| Date | 22 Dec 2026 |
| Found during | Real use: uploading 20+ photos from a phone into one trip |
| Severity | High: on a slow connection, every upload that started more than 5 minutes after pressing "upload" failed. Photos already uploaded were safe, but the rest had to be picked again by hand. |
| Status | Fixed, with tests that fail on the old code |

## What happened

The first photos of the batch uploaded normally. After that, one failed with
"S3 said 400" and most of the others with "S3 said 403". In total 12 photos
arrived.

Two of those 12 also showed "No location in photo", which looked like part of
the same problem.

## Background: presigned uploads

The browser uploads straight to S3, using a link signed by the API. The link
allows one file, with a fixed name, type and maximum size, and only for
**5 minutes**, so a leaked link is soon useless.

## Root cause

The upload page asked for the links of the **whole selection at once**, then
uploaded the photos three at a time. The 5 minutes started for every photo when
the batch started, not when its own upload began.

The logs show it exactly:

| Time | Event |
|---|---|
| 16:53:56 | The API signs the links for the whole batch |
| 16:54:42 – 16:57:42 | 9 photos arrive, 6 to 61 seconds apart (a slow phone connection) |
| 16:58:56 | **All links expire** |
| 16:59:50 – 17:00:52 | Exactly 3 more photos arrive |
| after that | Every remaining photo gets a 403 |

The 3 late photos fit the explanation: S3 checks the link when an upload
starts, and 3 uploads run at a time, so those were already under way when the
links expired.

Confirmed by sending S3 a link that had expired on purpose:
`403 AccessDenied: Invalid according to Policy: Policy expired.`

The single 400 was most likely a stalled connection (S3 answers a request that
stops sending data with a 400). The page did not record S3's reason, so this
one is not proven.

**The missing locations were not a bug.** The two files contain no GPS data at
all, while the other ten do. The phone had no position, or left it out when
sharing the photo.

### Why it was not caught earlier

- The browser test uploads 4 small files over a fast connection: seconds, not
  minutes.
- The unit tests used a fake upload that ignored the age of the link.
- Whether the bug appears depends on batch size **and** connection speed, and
  development had only fast connections and small batches.

## Fix (`frontend/src/uploader.js`)

1. **Ask for each link just before that photo's upload.** The queue can now
   take hours, because no link waits in it.
2. **Retry automatically**, up to 3 attempts per photo with a growing pause. A
   dropped connection on a phone is normal, not an error to show the user.
3. **Never add a photo twice.** If the connection drops, the photo may have
   arrived with only S3's answer lost. A retry therefore reuses the same link,
   which writes to the same key and is harmless. When a new link is needed, the
   page first asks the API whether the photo is already there.
4. **A "Try failed photos again" button**, so nobody has to pick them again.

### Why not just make the links last longer?

It would be a one-line change, but it only moves the limit: a bigger batch or a
slower connection fails again. It would also keep every link usable for longer
if it leaked. Asking just in time removes the limit and keeps links short-lived.

The cost is one small API request per photo instead of one per 50.

## Tests added (`frontend/tests/uploader.test.js`)

- 24 photos that take a minute each, with an S3 that refuses links older than
  5 minutes: all arrive and none is refused.
- A refused link is replaced by a new one.
- After a dropped connection the same link is used again.
- A photo that did arrive is not sent again.
- "Try again" repeats failed uploads, but not photos that already reached S3.

All five fail on the old code.

## What I learned

- An expiry time starts when a credential is created, not when it is used. Ask
  for short-lived credentials as late as possible.
- Test with realistic time, not only realistic data. A fake clock turns
  "24 photos over a slow connection" into a test that runs in milliseconds.
- Two symptoms reported together can have different causes. Checking the files
  themselves separated the missing GPS data from the failed uploads.
- "Retry" and "do it twice" are close neighbours. Decide what happens when the
  work succeeded but the answer was lost.
