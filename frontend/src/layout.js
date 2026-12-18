// Shared page parts: the app bar (desktop), the tab bar (mobile), and small
// UI states (loading, error, confirm dialog).
import { BookOpen, CircleUser, Map as MapIcon, MapPin, TriangleAlert, Upload } from "lucide";
import { el, icon, mount } from "./dom.js";

const LAST_TRIP_KEY = "postmark:last-trip";

export const rememberTrip = (tripId) => localStorage.setItem(LAST_TRIP_KEY, tripId);
const lastTrip = () => localStorage.getItem(LAST_TRIP_KEY);

export function wordmark() {
  return el("a", { class: "wordmark", href: "trips.html" }, "Post", el("em", {}, "Mark"));
}

/** @param {"trips"|"map"|"upload"|"account"} active */
export function renderAppBar(active) {
  const link = (key, href, label, iconNode) =>
    el(
      "a",
      { href, class: `nav-link${key === active ? " is-active" : ""}`, "aria-current": key === active ? "page" : null },
      icon(iconNode, 18),
      el("span", {}, label),
    );

  const header = document.getElementById("app-bar");
  mount(
    header,
    wordmark(),
    el(
      "nav",
      { class: "app-nav", "aria-label": "Main" },
      link("trips", "trips.html", "My trips", BookOpen),
      link("upload", "upload.html", "Upload", Upload),
    ),
    el("a", { class: "avatar", href: "account.html", "aria-label": "Your account" }, icon(CircleUser, 22)),
  );

  // Mobile tab bar. "Map" opens the last trip you looked at.
  const trip = lastTrip();
  mount(
    document.getElementById("tab-bar"),
    link("trips", "trips.html", "Trips", BookOpen),
    link("map", trip ? `trip.html?id=${encodeURIComponent(trip)}&view=map` : "trips.html", "Map", MapIcon),
    link("upload", "upload.html", "Upload", Upload),
    link("account", "account.html", "Profile", CircleUser),
  );
}

export function loading(container, label = "Loading") {
  mount(container, el("div", { class: "skeleton", role: "status", "aria-label": label }));
}

/** An error line with a retry action (DESIGN.md: error state). */
export function showError(container, message, retry) {
  mount(
    container,
    el(
      "div",
      { class: "error-state", role: "alert" },
      icon(TriangleAlert, 20),
      el("span", {}, message),
      retry ? el("button", { class: "btn btn--quiet btn--sm", type: "button", onclick: retry }, "Try again") : null,
    ),
  );
}

/**
 * A modal <dialog> (native: focus trap, Escape to close, accessible).
 * Resolves with the submitted form's values, or null if cancelled.
 */
export function formDialog({ title, fields, submitLabel, danger = false, body = null }) {
  return new Promise((resolve) => {
    const error = el("p", { class: "form-error", role: "alert" });
    const form = el(
      "form",
      { method: "dialog", class: "dialog__form" },
      el("h2", { class: "dialog__title" }, title),
      body,
      ...fields.map((f) =>
        el(
          "label",
          { class: "field" },
          el("span", { class: "field__label" }, f.label),
          el("input", { class: "input", ...f.input }),
        ),
      ),
      error,
      el(
        "div",
        { class: "dialog__actions" },
        el("button", { class: "btn btn--quiet", type: "button", value: "cancel", onclick: () => dialog.close() }, "Cancel"),
        el("button", { class: `btn ${danger ? "btn--danger" : "btn--primary"}`, type: "submit" }, submitLabel),
      ),
    );
    const dialog = el("dialog", { class: "dialog card" }, form);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      resolve(Object.fromEntries(new FormData(form)));
      dialog.close();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(null); // no effect if already resolved by submit
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export const confirmDialog = ({ title, message, confirmLabel }) =>
  formDialog({ title, fields: [], submitLabel: confirmLabel, danger: true, body: el("p", {}, message) }).then(
    (result) => result !== null,
  );

// Icons named in static HTML (<span data-icon="Upload">). Only these are
// bundled: Lucide is tree-shaken, so unused icons cost nothing.
const STATIC_ICONS = { BookOpen, MapPin, TriangleAlert, Upload };

export function fillIcons(root = document) {
  for (const slot of root.querySelectorAll("[data-icon]")) {
    const node = STATIC_ICONS[slot.dataset.icon];
    if (node) slot.replaceChildren(icon(node, Number(slot.dataset.size) || 20));
  }
}
