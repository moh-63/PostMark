import { describe, expect, it, vi } from "vitest";
import { MAX_BYTES, UploadError, UploadQueue, checkFile, contentTypeOf } from "../src/uploader.js";

const file = (name, size = 1000, type = "") => ({ name, size, type });

describe("checking files before upload", () => {
  it("accepts HEIC even when the browser gives no type", () => {
    expect(contentTypeOf(file("IMG_2041.HEIC"))).toBe("image/heic");
  });
  it("trusts a known browser type over the name", () => {
    expect(contentTypeOf(file("photo", 10, "image/jpeg"))).toBe("image/jpeg");
  });
  it("refuses other types, empty and oversized files", () => {
    expect(checkFile(file("notes.pdf", 10, "application/pdf")).ok).toBe(false);
    expect(checkFile(file("a.jpg", 0)).ok).toBe(false);
    expect(checkFile(file("a.jpg", MAX_BYTES + 1)).reason).toBe("Larger than 20 MB");
  });
});

function makeQueue({ photoFor = () => ({ status: "processed", city: "Lisbon" }), notFoundTimes = 1, upload, now } = {}) {
  let calls = 0;
  let links = 0;
  const deps = {
    createUploads: vi.fn(async (_trip, files) => ({
      uploads: files.map(() => ({ photo_id: `p${links++}`, url: "https://s3", fields: {} })),
    })),
    getPhoto: vi.fn(async (_trip, photoId) => {
      calls += 1;
      if (calls <= notFoundTimes) throw Object.assign(new Error("not yet"), { status: 404 });
      return { photo_id: photoId, ...photoFor(photoId) };
    }),
    upload: upload ?? vi.fn(async (_u, _f, _t, onProgress) => onProgress(1)),
    sleep: async () => {},
    now: now ?? (() => {
      let t = 0;
      return () => (t += 1000);
    })(),
  };
  return { queue: new UploadQueue(deps), deps };
}

describe("UploadQueue", () => {
  it("uploads, waits for the worker, and reports the city", async () => {
    const { queue } = makeQueue();
    queue.add([file("a.jpg")]);

    await queue.start("trip-1");

    expect(queue.items[0].status).toBe("located");
    expect(queue.items[0].photo.city).toBe("Lisbon");
    expect(queue.counts).toEqual({ total: 1, done: 1, finished: 1 });
  });

  it("marks photos without GPS and rejected files", async () => {
    const { queue } = makeQueue({
      notFoundTimes: 0,
      photoFor: (id) => (id === "p0" ? { status: "processed", city: null } : { status: "rejected" }),
    });
    queue.add([file("nogps.jpg"), file("broken.jpg")]);

    await queue.start("trip-1");

    expect(queue.items.map((i) => i.status)).toEqual(["no-location", "rejected"]);
  });

  it("never sends invalid files to the API", async () => {
    const { queue, deps } = makeQueue();
    queue.add([file("doc.pdf", 10, "application/pdf"), file("a.jpg")]);

    await queue.start("trip-1");

    expect(deps.createUploads).toHaveBeenCalledWith("trip-1", [{ content_type: "image/jpeg" }]);
    expect(queue.items[0].status).toBe("invalid");
  });

  it("asks for each link just before its upload, so a long queue never meets an expired one (bug 011)", async () => {
    // Every upload takes 1 minute; S3 refuses links older than 5 minutes.
    let clock = 0;
    const signed = new Map();
    const upload = vi.fn(async (link) => {
      if (clock - signed.get(link.photo_id) > 5 * 60_000) throw new UploadError(403);
      clock += 60_000;
    });
    const { queue, deps } = makeQueue({ upload, notFoundTimes: 0, now: () => clock });
    const createUploads = deps.createUploads.getMockImplementation();
    deps.createUploads.mockImplementation(async (...args) => {
      const result = await createUploads(...args);
      for (const link of result.uploads) signed.set(link.photo_id, clock);
      return result;
    });
    queue.add(Array.from({ length: 24 }, (_, n) => file(`p${n}.jpg`)));

    await queue.start("trip-1");

    expect(queue.items.every((i) => i.status === "located")).toBe(true);
    expect(upload).toHaveBeenCalledTimes(24); // no upload was refused and repeated
  });

  it("gets a new link when S3 refuses one", async () => {
    const upload = vi.fn().mockRejectedValueOnce(new UploadError(403)).mockResolvedValue();
    const { queue, deps } = makeQueue({ upload, notFoundTimes: 1 });
    queue.add([file("a.jpg")]);

    await queue.start("trip-1");

    expect(queue.items[0]).toMatchObject({ status: "located", photoId: "p1" });
    expect(deps.createUploads).toHaveBeenCalledTimes(2);
  });

  it("resends to the same link after a dropped connection, so a photo is never added twice", async () => {
    const upload = vi.fn().mockRejectedValueOnce(new Error("Network error")).mockRejectedValueOnce(new UploadError(400)).mockResolvedValue();
    const { queue, deps } = makeQueue({ upload, notFoundTimes: 0 });
    queue.add([file("a.jpg")]);

    await queue.start("trip-1");

    expect(queue.items[0]).toMatchObject({ status: "located", photoId: "p0" });
    expect(deps.createUploads).toHaveBeenCalledTimes(1);
  });

  it("does not send a photo again if it had arrived and only the answer was lost", async () => {
    let clock = 0;
    const upload = vi.fn(async () => {
      clock += 5 * 60_000; // by the next attempt the link is too old to reuse
      throw new Error("Network error");
    });
    const { queue, deps } = makeQueue({ upload, notFoundTimes: 0, now: () => clock });
    queue.add([file("a.jpg")]);

    await queue.start("trip-1");

    expect(queue.items[0]).toMatchObject({ status: "located", photoId: "p0" });
    expect(deps.createUploads).toHaveBeenCalledTimes(1);
  });

  it("can retry photos that failed, but not ones that already reached S3", async () => {
    const upload = vi.fn(async (_link, f) => {
      if (f.name === "a.jpg") throw new Error("Network error");
    });
    const { queue, deps } = makeQueue({ upload, notFoundTimes: Infinity });
    queue.add([file("a.jpg"), file("slow.jpg")]);
    await queue.start("trip-1");
    expect(upload).toHaveBeenCalledTimes(4); // 3 attempts + 1
    expect(queue.canRetry).toBe(true);

    queue.retryFailed();

    expect(queue.items.map((i) => i.status)).toEqual(["queued", "failed"]);

    // Into another trip: the old trip's link must not be reused.
    await queue.start("trip-2");
    expect(deps.createUploads).toHaveBeenLastCalledWith("trip-2", [{ content_type: "image/jpeg" }]);
  });

  it("a failed upload fails only that photo", async () => {
    const upload = vi.fn(async (u) => {
      if (u.photo_id === "p0") throw new Error("Network error");
    });
    const { queue } = makeQueue({ upload, notFoundTimes: 0 });
    queue.add([file("a.jpg"), file("b.jpg")]);

    await queue.start("trip-1");

    expect(queue.items.map((i) => i.status)).toEqual(["failed", "located"]);
    expect(queue.items[0].reason).toBe("Network error");
  });

  it("gives up polling after the timeout with a helpful message", async () => {
    const { queue } = makeQueue({ notFoundTimes: Infinity });
    queue.add([file("slow.jpg")]);

    await queue.start("trip-1");

    expect(queue.items[0].status).toBe("failed");
    expect(queue.items[0].reason).toMatch(/Still processing/);
  });

  it("a rate-limited batch fails its photos with the API's message", async () => {
    const { queue, deps } = makeQueue();
    deps.createUploads.mockRejectedValueOnce(new Error("Daily upload limit reached"));
    queue.add([file("a.jpg")]);

    await queue.start("trip-1");

    expect(queue.items[0]).toMatchObject({ status: "failed", reason: "Daily upload limit reached" });
  });
});
