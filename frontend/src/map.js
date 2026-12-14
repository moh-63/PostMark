// Leaflet + OpenStreetMap: free, no API key. One pin per city (the API
// groups photos by city), so no clustering plugin is needed.
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { el } from "./dom.js";

const WORLD = [[-50, -150], [70, 160]];

export function createMap(container, { interactive = true } = {}) {
  const map = L.map(container, {
    zoomControl: false, // added top-right below, where the wireframes have it
    dragging: interactive,
    scrollWheelZoom: false, // the page scrolls; zoom with the buttons or pinch
    attributionControl: true,
  });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    // OSM's tile policy requires this credit.
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    className: "map-tiles", // softened with --map-tile-filter in CSS
  }).addTo(map);
  if (interactive) L.control.zoom({ position: "topright" }).addTo(map);
  map.fitBounds(WORLD);
  return map;
}

/** A pin: an ink dot with a shell ring; a count when several photos share it. */
export function pinIcon(count, selected = false) {
  const html = el(
    "span",
    { class: `pin${selected ? " pin--selected" : ""}` },
    count > 1 ? el("span", { class: "pin__count" }, count) : null,
  );
  const size = count > 1 ? 34 : 22;
  return L.divIcon({ html, className: "pin-wrap", iconSize: [size, size] });
}

/** Zoom to show every pin (or the world if there are none). */
export function fitPins(map, pins, maxZoom = 12) {
  if (!pins.length) return map.fitBounds(WORLD);
  const bounds = L.latLngBounds(pins.map((p) => [p.lat, p.lon]));
  map.fitBounds(bounds, { padding: [48, 48], maxZoom });
}

export { L };
