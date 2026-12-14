import "../base.js";
import { isSignedIn } from "../auth.js";
import { fillIcons } from "../layout.js";

fillIcons();

// Signed-in visitors get a shortcut into their journal instead of sign-up.
if (await isSignedIn()) {
  for (const cta of document.querySelectorAll("[data-cta]")) {
    cta.textContent = "Open your journal";
    cta.href = "trips.html";
  }
  for (const link of document.querySelectorAll("[data-signed-out]")) link.hidden = true;
}
