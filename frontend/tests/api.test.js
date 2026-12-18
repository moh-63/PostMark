import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/auth.js", () => ({ accessToken: vi.fn(async () => "token-123") }));
vi.mock("../src/config.js", () => ({ config: { apiUrl: "https://api.test" } }));

const { request, ApiError } = await import("../src/api.js");

const respond = (status, body) => vi.fn(async () => ({ status, ok: status < 400, json: async () => body }));

describe("api.request", () => {
  beforeEach(() => window.history.replaceState({}, "", "/trips.html"));

  it("sends the access token and JSON body", async () => {
    const fetchFn = respond(200, { ok: true });

    await request("POST", "/trips", { name: "Lisbon" }, fetchFn);

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("https://api.test/trips");
    expect(init.headers.Authorization).toBe("Bearer token-123");
    expect(JSON.parse(init.body)).toEqual({ name: "Lisbon" });
  });

  it("turns FastAPI errors into readable messages", async () => {
    await expect(request("PATCH", "/trips/x", {}, respond(422, { detail: "the trip ends before it starts" }))).rejects.toThrow(
      "The trip ends before it starts",
    );
    const pydantic = { detail: [{ msg: "Value error, the trip ends before it starts" }] };
    await expect(request("POST", "/trips", {}, respond(422, pydantic))).rejects.toThrow(/^The trip ends before it starts$/);
    await expect(request("GET", "/x", undefined, respond(422, { detail: [{ msg: "field required" }] }))).rejects.toThrow("Field required");
  });

  it("keeps the HTTP status on the error", async () => {
    const error = await request("GET", "/trips/x", undefined, respond(404, { detail: "trip not found" })).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(404);
  });

  it("returns null for 204 No Content", async () => {
    expect(await request("DELETE", "/trips/x", undefined, respond(204))).toBeNull();
  });
});
