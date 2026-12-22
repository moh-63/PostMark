// What the pages use: a globe plus an accessible list of the same pins.
//
// This file is small and loaded with the page. three.js and the country data
// (createGlobe.js) are loaded only when a page actually shows a globe, so
// the other pages never download them.
import { el, mount } from "../dom.js";
import { plural } from "../format.js";
import { groupByCountry, placesLine } from "./pins.js";

/**
 * @param {{
 *   globeEl: HTMLElement,          // sized by CSS
 *   listEl: HTMLElement,           // where the pin list goes
 *   label: string,                 // aria-label for the canvas
 *   renderPopup?: (pin) => Node,   // card shown next to a clicked pin
 *   onSelect: (pin, view) => void, // what a pin (or list item) does
 * }} options
 */
export function mountGlobeView({ globeEl, listEl, label, renderPopup, onSelect }) {
  let globe = null;
  let disposed = false;
  let pending = { pins: null, pinOptions: {}, fit: null, autoRotate: null };

  const view = {
    get hasGlobe() {
      return globe !== null;
    },
    setPins(pins, pinOptions = {}) {
      renderList(pins);
      if (globe) globe.setPins(pins, pinOptions);
      else pending = { ...pending, pins, pinOptions };
    },
    fitPins(pins) {
      if (globe) return globe.fitPins(pins);
      pending.fit = pins;
      return Promise.resolve();
    },
    setAutoRotate(on) {
      if (globe) globe.setAutoRotate(on);
      else pending.autoRotate = on;
    },
    async showPin(pin) {
      await globe?.showPin(pin);
    },
    openPopup(pin) {
      globe?.openPopup(pin);
    },
    /**
     * Scroll the globe into view if it isn't (on phones the list sits below
     * it), and resolve once it's there, so the fly-to that follows is seen.
     */
    async bringIntoView() {
      const box = globeEl.getBoundingClientRect();
      const appBar = document.getElementById("app-bar")?.offsetHeight ?? 0; // sticky: covers the top
      const visible = box.top >= appBar && box.bottom <= window.innerHeight;
      if (visible) return;
      const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
      globeEl.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
      if (!smooth) return;
      // Wait for the scroll to finish ("scrollend" where supported, else a timeout).
      await new Promise((resolve) => {
        const done = () => resolve();
        window.addEventListener("scrollend", done, { once: true });
        setTimeout(done, 700);
      });
    },
    /** Release the WebGL context and listeners (also done on pagehide). */
    dispose() {
      disposed = true;
      globe?.dispose();
      globe = null;
    },
  };

  function renderList(pins) {
    const countries = groupByCountry(pins);
    if (!countries.length) {
      mount(listEl, el("p", { class: "muted" }, "No places yet. Photos with a location appear here and on the globe."));
      return;
    }
    // Real lists of buttons, one list per country: reachable with Tab,
    // announced by screen readers ("Spain, list, 2 items"), and the same
    // action as clicking the pin on the globe.
    mount(
      listEl,
      countries.map(({ country, count, cities }) =>
        el(
          "div",
          { class: "pin-group" },
          el(
            "p",
            { class: "pin-group__head" },
            el("span", { class: "pin-group__country" }, country),
            el("span", { class: "mono" }, plural(count, "photo")),
          ),
          el("ul", { class: "pin-list", "aria-label": country }, cities.map(cityRow)),
        ),
      ),
    );
  }

  const cityRow = (pin) =>
    el(
      "li",
      {},
      el(
        "button",
        { type: "button", class: "pin-list__item", onclick: () => onSelect(pin, view) },
        el("span", { class: "pin-list__dot", "aria-hidden": "true" }),
        el(
          "span",
          { class: "pin-list__name" },
          el("span", { class: "pin-list__city" }, pin.city),
          placesLine(pin) ? el("span", { class: "pin-list__places" }, placesLine(pin)) : null,
        ),
        el("span", { class: "mono" }, plural(pin.count, "photo")),
      ),
    );

  function showFallback(message) {
    globeEl.classList.add("globe-fallback");
    mount(
      globeEl,
      el(
        "div",
        { class: "globe-fallback__message", role: "note" },
        el("p", {}, message),
        el("p", { class: "muted" }, "Your places are listed below."),
      ),
    );
  }

  view.ready = (async () => {
    globeEl.classList.add("globe-loading");
    try {
      const { createGlobe, GlobeUnavailableError } = await import("./createGlobe.js");
      try {
        const created = await createGlobe(globeEl, { label, renderPopup });
        if (disposed) return created.dispose(); // the page moved on while it loaded
        globe = created;
      } catch (error) {
        if (error instanceof GlobeUnavailableError) {
          showFallback("The 3D globe needs WebGL, which this browser or device doesn't support.");
          return;
        }
        throw error;
      }
    } catch {
      showFallback("The globe couldn't be loaded. Check your connection and refresh.");
      return;
    } finally {
      globeEl.classList.remove("globe-loading");
    }

    globe.onPinClick((pin) => onSelect(pin, view));
    if (pending.pins) globe.setPins(pending.pins, pending.pinOptions);
    if (pending.autoRotate !== null) globe.setAutoRotate(pending.autoRotate);
    if (pending.fit) globe.fitPins(pending.fit);

    // Free the WebGL context and listeners when leaving the page (browsers
    // allow only a handful of contexts; the back/forward cache keeps pages).
    window.addEventListener("pagehide", () => view.dispose(), { once: true });
  })();

  return view;
}
