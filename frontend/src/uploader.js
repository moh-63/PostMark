// Upload queue: the browser sends each photo straight to S3 with a presigned
// POST, then polls the API until the worker has processed it.
//
// Status of each item:
//   queued -> uploading (progress 0..1) -> processing -> located | no-location
//                                       \-> rejected (not a valid image)
//   invalid (refused before upload: type or size)   failed (network/API error)
//
// The network calls are passed in (deps), so the logic is unit-tested
// without a browser upload or real AWS.

export const MAX_BYTES = 20 * 1024 * 1024; // same limit as the S3 upload policy
const PARALLEL_UPLOADS = 3;
const UPLOAD_ATTEMPTS = 3;
const RETRY_AFTER_MS = 1000; // then doubled
// S3 refuses a link 5 minutes after it was signed (UPLOAD_URL_EXPIRES_SECONDS
// in api/upload.py). Stop reusing one a minute earlier.
const LINK_USABLE_MS = 4 * 60_000;
const POLL_EVERY_MS = 2000;
const POLL_TIMEOUT_MS = 120_000;

const TYPES_BY_EXTENSION = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic" };

/** The content type the API accepts, or null. Browsers often report HEIC as "". */
export function contentTypeOf(file) {
  const fromName = TYPES_BY_EXTENSION[file.name.split(".").pop()?.toLowerCase() ?? ""];
  if (Object.values(TYPES_BY_EXTENSION).includes(file.type)) return file.type;
  return fromName ?? null;
}

export function checkFile(file) {
  const contentType = contentTypeOf(file);
  if (!contentType) return { ok: false, reason: "Only JPG, PNG or HEIC photos" };
  if (file.size > MAX_BYTES) return { ok: false, reason: "Larger than 20 MB" };
  if (file.size === 0) return { ok: false, reason: "Empty file" };
  return { ok: true, contentType };
}

/** An upload S3 answered with an error. The page shows the message; code reads the status. */
export class UploadError extends Error {
  constructor(status) {
    super("The upload didn't go through");
    this.status = status;
  }
}

/** POST a file to S3 with the presigned fields, reporting progress. */
export function postToS3(upload, file, contentType, onProgress) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(upload.fields)) form.append(name, value);
    form.set("Content-Type", contentType);
    form.append("file", file); // must be the last field (S3 rule)

    const xhr = new XMLHttpRequest(); // fetch() cannot report upload progress
    xhr.open("POST", upload.url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new UploadError(xhr.status)));
    xhr.onerror = () => reject(new Error("Network error"));
    xhr.send(form);
  });
}

export class UploadQueue {
  /**
   * @param {{
   *   createUploads: (tripId: string, files: {content_type: string}[]) => Promise<any>,
   *   getPhoto: (tripId: string, photoId: string) => Promise<any>,
   *   upload?: typeof postToS3,
   *   sleep?: (ms: number) => Promise<void>,
   *   now?: () => number,
   * }} deps
   * @param {(items: any[]) => void} onChange
   */
  constructor(deps, onChange = () => {}) {
    this.deps = {
      upload: postToS3,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      ...deps,
    };
    this.onChange = onChange;
    this.items = [];
    this.cancelled = false;
  }

  add(files) {
    for (const file of files) {
      const check = checkFile(file);
      this.items.push({
        id: crypto.randomUUID(),
        file,
        name: file.name,
        contentType: check.contentType,
        status: check.ok ? "queued" : "invalid",
        reason: check.ok ? null : check.reason,
        progress: 0,
        photo: null,
      });
    }
    this.changed();
  }

  get counts() {
    const done = ["located", "no-location"];
    const finished = [...done, "rejected", "invalid", "failed"];
    return {
      total: this.items.length,
      done: this.items.filter((i) => done.includes(i.status)).length,
      finished: this.items.filter((i) => finished.includes(i.status)).length,
    };
  }

  cancel() {
    this.cancelled = true;
  }

  /** Upload every queued item into the trip. Resolves when all are finished. */
  async start(tripId) {
    this.cancelled = false;
    this.polls = [];
    // A few uploads at a time: enough to fill the connection, without
    // starting 100 at once and making every one of them slow.
    const pending = this.items.filter((i) => i.status === "queued");
    const runners = Array.from({ length: PARALLEL_UPLOADS }, async () => {
      while (pending.length && !this.cancelled) await this.process(tripId, pending.shift());
    });
    await Promise.all(runners);
    for (const item of pending) this.fail(item, "Cancelled", { canRetry: true });
    await Promise.all(this.polls);
  }

  async process(tripId, item) {
    try {
      item.status = "uploading";
      this.changed();
      await this.send(tripId, item);
      item.status = "processing";
      item.progress = 1;
      this.changed();
      // Polling happens in the background so the next upload can start now.
      this.polls.push(this.poll(tripId, item));
    } catch (error) {
      this.fail(item, error.message, { canRetry: true });
    }
  }

  /**
   * Upload one photo, trying again if the connection drops.
   *
   * The link is requested here, right before the photo's turn, not for the
   * whole selection up front: links expire after 5 minutes, so on a slow
   * connection the photos at the back of the queue were refused (bug 011).
   */
  async send(tripId, item) {
    // A link belongs to one trip: after "try again" into another, start afresh.
    if (item.tripId !== tripId) Object.assign(item, { tripId, link: null, photoId: null });
    for (let attempt = 1; ; attempt += 1) {
      if (!item.link || this.deps.now() - item.signedAt > LINK_USABLE_MS) {
        // An earlier attempt may have arrived with only the answer lost: a
        // new link would then add the photo twice, so look for it first.
        if (item.photoId && (await this.arrived(tripId, item))) return;
        const { uploads } = await this.deps.createUploads(tripId, [{ content_type: item.contentType }]);
        item.link = uploads[0];
        item.signedAt = this.deps.now();
        item.photoId = item.link.photo_id;
      }
      try {
        return await this.deps.upload(item.link, item.file, item.contentType, (progress) => {
          item.progress = progress;
          this.changed();
        });
      } catch (error) {
        // 403: S3 refused this link, so get a new one. Otherwise reuse it:
        // sending the same photo to the same key twice is harmless.
        if (error.status === 403) item.link = null;
        if (attempt === UPLOAD_ATTEMPTS || this.cancelled) throw error;
        item.progress = 0;
        this.changed();
        await this.deps.sleep(RETRY_AFTER_MS * 2 ** (attempt - 1));
      }
    }
  }

  async arrived(tripId, item) {
    try {
      await this.deps.getPhoto(tripId, item.photoId);
      return true;
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  get canRetry() {
    return this.items.some((i) => i.status === "failed" && i.canRetry);
  }

  /** Put photos whose upload failed back in the queue; call start() after. */
  retryFailed() {
    for (const item of this.items) {
      if (item.status !== "failed" || !item.canRetry) continue;
      Object.assign(item, { status: "queued", reason: null, progress: 0 });
    }
    this.changed();
  }

  /** Ask the API until the worker has saved the photo (404 until then). */
  async poll(tripId, item) {
    const started = this.deps.now();
    while (this.deps.now() - started < POLL_TIMEOUT_MS) {
      await this.deps.sleep(POLL_EVERY_MS);
      try {
        const photo = await this.deps.getPhoto(tripId, item.photoId);
        item.photo = photo;
        if (photo.status === "rejected") {
          item.status = "rejected";
          item.reason = "Could not read this image";
        } else {
          item.status = photo.city ? "located" : "no-location";
        }
        this.changed();
        return;
      } catch (error) {
        if (error.status !== 404) return this.fail(item, error.message);
      }
    }
    this.fail(item, "Still processing. Check the trip in a minute.");
  }

  /** canRetry: the upload itself failed, so it makes sense to send the photo again. */
  fail(item, reason, { canRetry = false } = {}) {
    item.status = "failed";
    item.canRetry = canRetry;
    item.reason = reason;
    this.changed();
  }

  changed() {
    this.onChange(this.items);
  }
}
