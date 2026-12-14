// The only place that talks to the API. Adds the access token, turns error
// responses into ApiError, and sends the user to sign in on a 401.
import { accessToken } from "./auth.js";
import { config } from "./config.js";

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** @param {typeof fetch} [fetchFn] injectable for tests */
export async function request(method, path, body, fetchFn = fetch) {
  const token = await accessToken();
  const response = await fetchFn(`${config.apiUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (response.status === 401) {
    const next = window.location.pathname + window.location.search;
    window.location.assign(`login.html?next=${encodeURIComponent(next)}`);
    throw new ApiError(401, "Please sign in again.");
  }
  if (response.status === 204) return null;

  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, errorMessage(response.status, data));
  return data;
}

function errorMessage(status, data) {
  // FastAPI sends {"detail": "text"} or, for validation errors, a list.
  const detail = data?.detail;
  if (typeof detail === "string") return capitalise(detail);
  // Pydantic prefixes custom validator messages with "Value error, ".
  if (Array.isArray(detail) && detail[0]?.msg) return capitalise(detail[0].msg.replace(/^Value error, /, ""));
  if (status === 429) return "Too many requests. Please wait a moment and try again.";
  return "Something went wrong. Please try again.";
}

const capitalise = (text) => text.charAt(0).toUpperCase() + text.slice(1);

export const api = {
  listTrips: () => request("GET", "/trips"),
  createTrip: (trip) => request("POST", "/trips", trip),
  getTrip: (id) => request("GET", `/trips/${id}`),
  updateTrip: (id, changes) => request("PATCH", `/trips/${id}`, changes),
  deleteTrip: (id) => request("DELETE", `/trips/${id}`),
  createUploads: (tripId, files) => request("POST", `/trips/${tripId}/uploads`, { files }),
  getPhoto: (tripId, photoId) => request("GET", `/trips/${tripId}/photos/${photoId}`),
  deletePhoto: (tripId, photoId) => request("DELETE", `/trips/${tripId}/photos/${photoId}`),
  deleteAccount: () => request("DELETE", "/account"),
};
