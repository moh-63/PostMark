import { describe, expect, it, vi } from "vitest";
import { MAX_BYTES, UploadQueue, checkFile, contentTypeOf } from "../src/uploader.js";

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

function makeQueue({ photoFor = () => ({ status: "processed", city: "Lisbon" }), notFoundTimes = 1, upload } = {}) {
  let calls = 0;
  const deps = {
    createUploads: vi.fn(async (_trip, files) => ({
      uploads: files.map((_, n) => ({ photo_id: `p${calls * 100 + n}`, url: "https://s3", fields: {} })),
    })),
    getPhoto: vi.fn(async (_trip, photoId) => {
      calls += 1;
      if (calls <= notFoundTimes) throw Object.assign(new Error("not yet"), { status: 404 });
      return { photo_id: photoId, ...photoFor(photoId) };
    }),
    upload: upload ?? vi.fn(async (_u, _f, _t, onProgress) => onProgress(1)),
    sleep: async () => {},
    now: (() => {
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

  it("asks for presigned uploads in batches of 50", async () => {
    const { queue, deps } = makeQueue({ notFoundTimes: 0 });
    queue.add(Array.from({ length: 120 }, (_, n) => file(`p${n}.jpg`)));

    await queue.start("trip-1");

    expect(deps.createUploads.mock.calls.map((c) => c[1].length)).toEqual([50, 50, 20]);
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
