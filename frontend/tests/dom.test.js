import { describe, expect, it, vi } from "vitest";
import { el } from "../src/dom.js";

describe("el() keeps user text as text (XSS rule)", () => {
  it("never parses strings as HTML", () => {
    const evil = '<img src=x onerror="window.hacked=true">';
    const node = el("p", {}, evil);

    expect(node.textContent).toBe(evil);
    expect(node.querySelector("img")).toBeNull();
    expect(node.children).toHaveLength(0);
  });

  it("sets attributes as values, not markup", () => {
    const node = el("a", { href: "trip.html?id=1", title: '"><script>' });
    expect(node.getAttribute("title")).toBe('"><script>');
    expect(node.querySelector("script")).toBeNull();
  });

  it("wires event handlers and skips empty children", () => {
    const onClick = vi.fn();
    const node = el("button", { onclick: onClick }, null, false, "Go", 3);
    node.click();
    expect(onClick).toHaveBeenCalledOnce();
    expect(node.textContent).toBe("Go3");
  });
});
