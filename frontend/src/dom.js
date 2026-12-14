// Tiny helpers for building the page safely.
//
// Security rule (CLAUDE.md): text from users or the API (trip names, places,
// notes) is always inserted as TEXT, never parsed as HTML. el() turns every
// string child into a text node, so a trip called "<img onerror=...>" shows
// those characters instead of running code. innerHTML is not used anywhere.
import { createElement } from "lucide";

/**
 * el("a", { href: "/x", class: "btn" }, "Text", childNode)
 * @param {string} tag
 * @param {Record<string, any>} [attrs]
 * @param {...(Node|string|number|null|undefined|false)} children
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "dataset") {
      Object.assign(node.dataset, value);
    } else {
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }
  append(node, children);
  return node;
}

export function append(parent, children) {
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

/** Replace all children of a node. */
export function mount(parent, ...children) {
  parent.replaceChildren();
  return append(parent, children);
}

/** A Lucide icon as an inline SVG (decorative: hidden from screen readers). */
export function icon(iconNode, size = 20) {
  const svg = createElement(iconNode);
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("stroke-width", "1.5");
  return svg;
}

/** Read a query-string parameter: trip.html?id=... */
export function param(name) {
  return new URLSearchParams(window.location.search).get(name);
}
