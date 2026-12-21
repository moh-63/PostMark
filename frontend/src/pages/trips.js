// My trips: trip list beside a globe of every photo (PAGES.md page 3).
import { Ellipsis, Image } from "lucide";
import "../base.js";
import { api } from "../api.js";
import { requireUser } from "../auth.js";
import { el, icon, mount } from "../dom.js";
import { formatDateRange, plural } from "../format.js";
import { confirmDialog, formDialog, loading, renderAppBar, showError } from "../layout.js";
import { mountGlobeView } from "../globe/globeView.js";

await requireUser();
renderAppBar("trips");

const listEl = document.getElementById("trip-list");
const statsEl = document.getElementById("trips-stats");
const badge = document.getElementById("map-badge");
const globe = mountGlobeView({
  globeEl: document.getElementById("globe"),
  listEl: document.getElementById("pin-list"),
  label: "Globe with every place from your trips",
  renderPopup: pinPopup,
  // Same as the Leaflet marker: a card with the city and "Open trip". Without
  // WebGL there is no globe to show a card on, so the list opens the trip.
  onSelect: async (pin, view) => {
    if (!view.hasGlobe) return window.location.assign(tripUrl(pin));
    // On phones the list is below the globe: scroll up first so the fly-to
    // and the card are seen, then bring the pin round.
    await view.bringIntoView();
    await view.showPin(pin);
  },
});

let data = { trips: [], pins: [], stats: {} };
let selected = null;

async function load() {
  loading(listEl, "Loading trips");
  try {
    data = await api.listTrips();
    render();
  } catch (error) {
    showError(listEl, error.message, load);
  }
}

function render() {
  const { trips, stats } = data;
  statsEl.textContent = [plural(trips.length, "trip"), plural(stats.photos, "photo"), plural(stats.countries, "country", "countries")].join(" · ");

  if (!trips.length) {
    mount(
      listEl,
      el(
        "div",
        { class: "empty" },
        el("p", { class: "empty__line" }, "Your first trip starts here."),
        el("button", { class: "btn btn--primary", type: "button", onclick: newTrip }, "Create a trip"),
      ),
    );
  } else {
    mount(listEl, el("ul", { class: "trip-list" }, trips.map(tripRow)));
  }
  drawPins();
}

// Leaving the trip list clears the selection, so the globe can spin again.
listEl.addEventListener("mouseleave", () => select(null));
listEl.addEventListener("focusout", (event) => {
  if (!listEl.contains(event.relatedTarget)) select(null);
});

function tripRow(trip) {
  const cover = trip.cover_url
    ? el("img", { class: "trip-row__cover", src: trip.cover_url, alt: "", loading: "lazy" })
    : el("span", { class: "trip-row__cover" }, icon(Image, 22));
  const dates = formatDateRange(trip.start_date ?? trip.stats.first_date, trip.end_date ?? trip.stats.last_date);
  const menuButton = el(
    "button",
    { class: "icon-btn", type: "button", "aria-label": `Options for ${trip.name}`, "aria-haspopup": "menu" },
    icon(Ellipsis, 20),
  );
  const row = el(
    "li",
    {
      class: `trip-row${trip.trip_id === selected ? " is-selected" : ""}`,
      onmouseenter: () => select(trip.trip_id),
      onfocusin: () => select(trip.trip_id),
    },
    cover,
    el(
      "div",
      {},
      el("a", { class: "trip-row__name", href: `trip.html?id=${encodeURIComponent(trip.trip_id)}` }, trip.name),
      el("p", { class: "mono" }, [dates, plural(trip.stats.photos, "photo")].filter(Boolean).join(" · ")),
    ),
    menuButton,
  );
  menuButton.addEventListener("click", () => openMenu(row, trip));
  return row;
}

function openMenu(row, trip) {
  row.querySelector(".menu")?.remove();
  const button = row.querySelector(".icon-btn");
  const item = (label, action, danger = false) =>
    el("button", { type: "button", role: "menuitem", class: danger ? "is-danger" : null, onclick: () => { close(); action(trip); } }, label);
  const menu = el(
    "div",
    { class: "menu card", role: "menu" },
    item("Rename trip", renameTrip),
    item("Edit dates", editDates),
    item("Delete trip…", deleteTrip, true),
  );

  // Close on a click outside the menu, or on Escape (focus goes back to the button).
  const onEvent = (event) => {
    if (event.type === "keydown" && event.key !== "Escape") return;
    if (event.type === "click" && menu.contains(event.target)) return;
    close();
    if (event.type === "keydown") button.focus();
  };
  function close() {
    menu.remove();
    document.removeEventListener("click", onEvent, true);
    document.removeEventListener("keydown", onEvent, true);
  }

  row.append(menu);
  menu.querySelector("button").focus();
  // Next tick, so the click that opened the menu does not close it again.
  setTimeout(() => {
    document.addEventListener("click", onEvent, true);
    document.addEventListener("keydown", onEvent, true);
  });
}

/** Highlight one trip: other pins fade back and the globe flies to its pins. */
function select(tripId) {
  if (selected === tripId) return;
  selected = tripId;
  for (const row of listEl.querySelectorAll(".trip-row")) row.classList.remove("is-selected");
  const index = data.trips.findIndex((t) => t.trip_id === tripId);
  listEl.querySelectorAll(".trip-row")[index]?.classList.add("is-selected");
  drawPins();
}

function drawPins() {
  const trip = data.trips.find((t) => t.trip_id === selected);
  globe.setPins(data.pins, { highlight: trip ? (pin) => pin.trip_ids.includes(trip.trip_id) : null });
  if (trip) {
    badge.textContent = `${trip.name} · ${plural(trip.stats.photos, "photo")} · ${plural(trip.stats.cities, "place")}`;
    // A selected trip: stop spinning and bring its pins into view.
    globe.setAutoRotate(false);
    const tripPins = data.pins.filter((p) => p.trip_ids.includes(trip.trip_id));
    if (tripPins.length) globe.fitPins(tripPins);
  } else {
    globe.setAutoRotate(true); // resumes after a few seconds of idle
  }
  badge.hidden = !trip;
}

const tripUrl = (pin) => `trip.html?id=${encodeURIComponent(pin.trip_ids[0])}`;

function pinPopup(pin) {
  return el(
    "div",
    { class: "pin-popup" },
    el("p", { class: "pin-popup__title" }, pin.city),
    el("p", { class: "mono" }, [pin.country, plural(pin.count, "photo")].filter(Boolean).join(" · ")),
    pin.thumb_url ? el("img", { src: pin.thumb_url, alt: `Photo taken in ${pin.city}` }) : null,
    el("a", { class: "btn btn--secondary btn--sm", href: tripUrl(pin) }, "Open trip"),
  );
}

// --- Create, rename, dates, delete ---------------------------------------------

const dateFields = (trip = {}) => [
  { label: "Start date (optional)", input: { type: "date", name: "start_date", value: trip.start_date ?? "" } },
  { label: "End date (optional)", input: { type: "date", name: "end_date", value: trip.end_date ?? "" } },
];

async function withErrorRetry(action) {
  try {
    await action();
    await load();
  } catch (error) {
    alert(error.message); // simple and accessible; failures here are rare
  }
}

async function newTrip() {
  const values = await formDialog({
    title: "New trip",
    submitLabel: "Create trip",
    fields: [{ label: "Name", input: { name: "name", required: true, maxlength: 80, placeholder: "Lisbon weekend" } }, ...dateFields()],
  });
  if (!values) return;
  await withErrorRetry(async () => {
    const trip = await api.createTrip({ name: values.name, start_date: values.start_date || null, end_date: values.end_date || null });
    window.location.assign(`upload.html?trip=${encodeURIComponent(trip.trip_id)}`);
  });
}

async function renameTrip(trip) {
  const values = await formDialog({
    title: "Rename trip",
    submitLabel: "Save",
    fields: [{ label: "Name", input: { name: "name", required: true, maxlength: 80, value: trip.name } }],
  });
  if (values) await withErrorRetry(() => api.updateTrip(trip.trip_id, { name: values.name }));
}

async function editDates(trip) {
  const values = await formDialog({ title: "Edit dates", submitLabel: "Save", fields: dateFields(trip) });
  if (values) {
    await withErrorRetry(() =>
      api.updateTrip(trip.trip_id, { start_date: values.start_date || null, end_date: values.end_date || null }),
    );
  }
}

async function deleteTrip(trip) {
  const ok = await confirmDialog({
    title: `Delete “${trip.name}”?`,
    message: `This deletes the trip and its ${plural(trip.stats.photos, "photo")} for good.`,
    confirmLabel: "Delete trip",
  });
  if (ok) await withErrorRetry(() => api.deleteTrip(trip.trip_id));
}

document.getElementById("new-trip").addEventListener("click", newTrip);
load();
