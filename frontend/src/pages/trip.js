// Trip: one trip as a journal (PAGES.md page 4). Header with stats and the
// trip globe, then photos day by day. Clicking a photo opens the photo panel.
import { ArrowLeft, ArrowRight, CalendarDays, Map as MapIcon, MapPinOff, Upload, X } from "lucide";
import "../base.js";
import { api } from "../api.js";
import { requireUser } from "../auth.js";
import { el, icon, mount, param } from "../dom.js";
import { formatCoords, formatDateRange, formatDay, formatTime, monthName, plural } from "../format.js";
import { confirmDialog, loading, rememberTrip, renderAppBar, showError } from "../layout.js";
import { mountGlobeView } from "../globe/globeView.js";

await requireUser();
renderAppBar(param("view") === "map" ? "map" : "trips");

const tripId = param("id");
const root = document.getElementById("trip");
const panel = document.getElementById("photo-panel");
if (!tripId) window.location.replace("404.html");
rememberTrip(tripId);

let detail = null;
let photos = []; // processed photos in journal order (the panel steps through these)
let globe = null;

async function load() {
  loading(root, "Loading trip");
  try {
    detail = await api.getTrip(tripId);
  } catch (error) {
    if (error.status === 404) return window.location.replace("404.html");
    return showError(root, error.message, load);
  }
  photos = detail.photos.filter((p) => p.status === "processed");
  document.title = `${detail.trip.name} · PostMark`;
  render();
}

function render() {
  const { trip } = detail;
  const { stats } = trip;
  // From the earliest photo to the latest. The API computes start/end from
  // the photos; the stats fallback (the same photo dates) keeps this page
  // right against an API from before that change, e.g. during a deploy.
  const start = trip.start_date ?? stats.first_date;
  const end = trip.end_date ?? stats.last_date;
  const sameMonth = start && end && start.slice(0, 7) === end.slice(0, 7);

  const header = el(
    "section",
    { class: "trip-hero" },
    el(
      "div",
      {},
      el("a", { class: "back-link label", href: "trips.html" }, icon(ArrowLeft, 16), "All trips"),
      el("p", { class: "label eyebrow" }, "Trip journal"),
      // "Lisbon weekend, in July." The month is the one accent word (DESIGN.md).
      el("h1", {}, trip.name, sameMonth ? [", in ", el("em", {}, `${monthName(start)}.`)] : null),
      el(
        "p",
        { class: "mono trip-hero__meta" },
        [formatDateRange(start, end), plural(stats.photos, "photo"), plural(stats.cities, "place")].filter(Boolean).join(" · "),
      ),
      el(
        "div",
        { class: "view-toggle", role: "group", "aria-label": "View" },
        viewButton("timeline", "Timeline", CalendarDays),
        viewButton("map", "Map", MapIcon),
      ),
      el(
        "div",
        { class: "trip-hero__actions" },
        el("a", { class: "btn btn--primary", href: `upload.html?trip=${encodeURIComponent(tripId)}` }, icon(Upload, 18), "Add photos"),
      ),
    ),
    el(
      "div",
      { class: "trip-map" },
      el("div", { class: "trip-map__globe" }, el("div", { class: "globe-host", id: "trip-globe" }), stamp()),
      el("div", { class: "places", id: "trip-places" }),
    ),
  );

  mount(root, header, el("section", { class: "trip-days", "aria-label": "Photos by day" }, days()));

  globe?.dispose(); // re-rendering (e.g. after deleting a photo): never keep two WebGL contexts
  globe = mountGlobeView({
    globeEl: document.getElementById("trip-globe"),
    listEl: document.getElementById("trip-places"),
    label: `Globe with the places of ${detail.trip.name}`,
    // Same as the Leaflet marker: open the first photo taken in that city.
    onSelect: (pin) => openPhoto(photos.findIndex((p) => pin.photo_ids.includes(p.photo_id))),
  });
  globe.setPins(detail.pins);
  globe.setAutoRotate(false); // a trip is open: keep its pins in view
  globe.fitPins(detail.pins);
  setView(param("view") === "map" ? "map" : "timeline");
}

/** The postmark: country code and month, the brand's stamp (one per view). */
function stamp() {
  const first = detail.trip.stats.first_date;
  const country = detail.pins[0]?.country_code;
  if (!first || !country) return null;
  const monthShort = monthName(first).slice(0, 3); // "Jul"
  const year = first.slice(2, 4); // "26"
  return el("div", { class: "stamp-round", "aria-hidden": "true" }, country, el("br"), `${monthShort} ${year}`);
}

function days() {
  if (!detail.photos.length) {
    return el(
      "div",
      { class: "empty" },
      el("p", { class: "empty__line" }, "No photos yet. Add the first ones."),
      el("a", { class: "btn btn--primary", href: `upload.html?trip=${encodeURIComponent(tripId)}` }, "Add photos"),
    );
  }
  const byId = new Map(photos.map((p) => [p.photo_id, p]));
  const rejected = detail.photos.filter((p) => p.status === "rejected");
  let dayNumber = 0;

  return [
    rejected.length
      ? el("p", { class: "chip chip--error rejected-note" }, `${plural(rejected.length, "file")} could not be read as photos`)
      : null,
    ...detail.days.map((day) => {
      const dayPhotos = day.photo_ids.map((id) => byId.get(id));
      const cities = [...new Set(dayPhotos.map((p) => p.city).filter(Boolean))];
      const title = day.date ? ["Day", el("em", {}, ++dayNumber)] : ["Undated"];
      return el(
        "article",
        { class: "day" },
        el(
          "header",
          { class: "day__head" },
          el("h2", {}, ...title),
          el("p", { class: "mono" }, [day.date && formatDay(day.date), cities.join(" → "), plural(dayPhotos.length, "photo")].filter(Boolean).join(" · ")),
        ),
        el("div", { class: `photo-grid${dayPhotos.length >= 5 ? " photo-grid--feature" : ""}` }, dayPhotos.map(photoTile)),
      );
    }),
  ];
}

function photoTile(photo) {
  const index = photos.indexOf(photo);
  return el(
    "button",
    { class: "photo-tile", type: "button", onclick: () => openPhoto(index), "aria-label": describe(photo) },
    el("img", { src: photo.thumb_url, alt: "", loading: "lazy", width: photo.width, height: photo.height }),
    photo.city ? null : el("span", { class: "chip chip--warning" }, icon(MapPinOff, 14), "No location"),
  );
}

/** Alt text defaults to place and date (DESIGN.md, accessibility). */
const describe = (p) => `Photo${p.place ? ` in ${p.place}` : ""}${p.taken_date ? `, ${formatDay(p.taken_date)}` : ""}`;

function viewButton(view, label, iconNode) {
  return el("button", { type: "button", dataset: { view }, "aria-pressed": "false", onclick: () => setView(view) }, icon(iconNode, 18), label);
}

/** Mobile only: Timeline / Map toggle (CSS hides the other view). */
function setView(view) {
  document.body.dataset.view = view;
  for (const button of root.querySelectorAll(".view-toggle button")) {
    button.setAttribute("aria-pressed", String(button.dataset.view === view));
  }
  if (view === "map" && globe) setTimeout(() => globe.fitPins(detail.pins)); // the globe resizes itself
}

// --- Photo panel ----------------------------------------------------------------

let current = -1;
let opener = null;

function openPhoto(index) {
  if (index < 0 || index >= photos.length) return;
  if (panel.hidden) opener = document.activeElement; // focus returns here on close
  current = index;
  const photo = photos[index];
  const navButton = (dir, iconNode, label, target) =>
    el("button", { class: `icon-btn photo-panel__nav photo-panel__nav--${dir}`, type: "button", "aria-label": label, disabled: target < 0 || target >= photos.length, onclick: () => openPhoto(target) }, icon(iconNode, 22));

  const details = [
    ["Taken", photo.taken_at ? `${formatDay(photo.taken_date)} · ${formatTime(photo.taken_at)}${photo.utc_offset ? ` (UTC${photo.utc_offset})` : ""}` : "Unknown"],
    ["Place", [photo.place, photo.city !== photo.place ? photo.city : null, photo.country].filter(Boolean).join(", ") || "No location in photo"],
    photo.lat != null ? ["Coordinates", formatCoords(photo.lat, photo.lon)] : null,
  ].filter(Boolean);

  mount(
    panel,
    el(
      "div",
      { class: "photo-panel__stage" },
      el("p", { class: "photo-panel__count mono" }, `${index + 1} / ${photos.length}`),
      navButton("prev", ArrowLeft, "Previous photo", index - 1),
      // width/height reserve the space before the image loads (no layout jump).
      el("img", { src: photo.image_url, alt: describe(photo), width: photo.width, height: photo.height }),
      navButton("next", ArrowRight, "Next photo", index + 1),
    ),
    el(
      "aside",
      { class: "photo-panel__side" },
      el("button", { class: "icon-btn photo-panel__close", type: "button", "aria-label": "Close photo", onclick: closePhoto }, icon(X, 22)),
      el("h2", { id: "photo-title" }, photo.city ? el("em", {}, photo.place ?? photo.city) : "Somewhere"),
      el("p", { class: "mono" }, photo.taken_date ? `${formatDay(photo.taken_date)} ${photo.taken_date.slice(0, 4)}` : ""),
      el("p", { class: "label eyebrow" }, "Details"),
      el("dl", { class: "detail-list" }, details.map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v)))),
      el(
        "div",
        { class: "photo-panel__actions" },
        el("a", { class: "btn btn--secondary btn--sm", href: photo.image_url, target: "_blank", rel: "noopener" }, "Open larger"),
        el("button", { class: "btn btn--quiet btn--sm is-danger", type: "button", onclick: () => deletePhoto(photo) }, "Delete photo"),
      ),
    ),
  );
  panel.hidden = false;
  document.body.style.overflow = "hidden";
  panel.querySelector(".photo-panel__close").focus();
}

function closePhoto() {
  panel.hidden = true;
  document.body.style.overflow = "";
  opener?.focus();
}

async function deletePhoto(photo) {
  const ok = await confirmDialog({ title: "Delete this photo?", message: "The photo and its thumbnails are deleted for good.", confirmLabel: "Delete photo" });
  if (!ok) return;
  try {
    await api.deletePhoto(tripId, photo.photo_id);
    closePhoto();
    await load();
  } catch (error) {
    alert(error.message);
  }
}

// Keyboard: arrows step through photos, Escape closes (only while open).
document.addEventListener("keydown", (event) => {
  if (panel.hidden || document.querySelector("dialog[open]")) return;
  if (event.key === "Escape") closePhoto();
  if (event.key === "ArrowLeft") openPhoto(current - 1);
  if (event.key === "ArrowRight") openPhoto(current + 1);
});

load();
