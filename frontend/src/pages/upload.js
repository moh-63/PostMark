// Upload: pick or drop photos into a trip and watch each one get processed
// (PAGES.md page 5). The queue logic lives in uploader.js (unit tested).
import { CalendarClock, Check, CircleX, LoaderCircle, MapPin, TriangleAlert } from "lucide";
import "../base.js";
import { api } from "../api.js";
import { requireUser } from "../auth.js";
import { el, icon, mount, param } from "../dom.js";
import { formatBytes, plural } from "../format.js";
import { fillIcons, renderAppBar, showError } from "../layout.js";
import { UploadQueue } from "../uploader.js";

await requireUser();
renderAppBar("upload");
fillIcons();

const select = document.getElementById("trip-select");
const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const list = document.getElementById("queue-list");
const countEl = document.getElementById("queue-count");
const emptyEl = document.getElementById("queue-empty");
const cancelButton = document.getElementById("cancel");
const retryButton = document.getElementById("retry");
const viewTrip = document.getElementById("view-trip");

const previews = new Map(); // item id -> object URL for a local preview
let running = false;
let frame = 0;

const queue = new UploadQueue(
  { createUploads: api.createUploads, getPhoto: api.getPhoto },
  // Progress events fire many times a second: redraw at most once per frame.
  () => (frame ||= requestAnimationFrame(() => { frame = 0; render(); })),
);

// --- Trip picker ----------------------------------------------------------------

try {
  const { trips } = await api.listTrips();
  if (!trips.length) {
    mount(
      dropzone.querySelector(".dropzone__inner"),
      el("h2", {}, "Create a trip first"),
      el("p", { class: "muted" }, "Photos are added to a trip, so the journal knows where they belong."),
      el("a", { class: "btn btn--primary", href: "trips.html" }, "Go to my trips"),
    );
    select.disabled = true;
  }
  const wanted = param("trip");
  mount(select, trips.map((t) => el("option", { value: t.trip_id, selected: t.trip_id === wanted }, t.name)));
} catch (error) {
  showError(dropzone, error.message, () => window.location.reload());
}

// --- Adding files ---------------------------------------------------------------

function addFiles(files) {
  if (!files.length || select.disabled) return;
  const before = queue.items.length;
  queue.add(files);
  for (const item of queue.items.slice(before)) {
    // Local preview for formats the browser can show (most cannot show HEIC).
    if (item.status === "queued" && item.contentType !== "image/heic") previews.set(item.id, URL.createObjectURL(item.file));
  }
  start();
}

async function start() {
  if (running) return; // files added during a run are picked up by the next loop
  running = true;
  select.disabled = true;
  cancelButton.hidden = false;
  viewTrip.hidden = true;
  retryButton.hidden = true;
  const tripId = select.value;
  while (queue.items.some((i) => i.status === "queued")) await queue.start(tripId);
  running = false;
  select.disabled = false;
  cancelButton.hidden = true;
  viewTrip.href = `trip.html?id=${encodeURIComponent(tripId)}`;
  viewTrip.hidden = queue.counts.done === 0;
  retryButton.hidden = !queue.canRetry;
  render();
}

fileInput.addEventListener("change", () => {
  addFiles([...fileInput.files]);
  fileInput.value = ""; // allow choosing the same file again
});
cancelButton.addEventListener("click", () => queue.cancel());
retryButton.addEventListener("click", () => {
  queue.retryFailed();
  start();
});

for (const type of ["dragenter", "dragover"]) {
  dropzone.addEventListener(type, (event) => {
    event.preventDefault();
    dropzone.classList.add("is-dragover");
  });
}
for (const type of ["dragleave", "drop"]) {
  dropzone.addEventListener(type, () => dropzone.classList.remove("is-dragover"));
}
dropzone.addEventListener("drop", (event) => {
  event.preventDefault();
  addFiles([...event.dataTransfer.files]);
});

// --- Rendering --------------------------------------------------------------------

const STATUS = {
  queued: { text: () => "Queued", icon: CalendarClock },
  uploading: { text: (i) => `Uploading · ${Math.round(i.progress * 100)}%`, icon: LoaderCircle },
  processing: { text: () => "Reading location…", icon: MapPin },
  located: { text: (i) => `Located · ${i.photo.city}`, icon: Check, tone: "is-success" },
  "no-location": { text: () => "No location in photo", icon: TriangleAlert, tone: "is-warning" },
  rejected: { text: (i) => i.reason, icon: CircleX, tone: "is-error" },
  invalid: { text: (i) => i.reason, icon: CircleX, tone: "is-error" },
  failed: { text: (i) => i.reason, icon: CircleX, tone: "is-error" },
};

function render() {
  const { total, done, finished } = queue.counts;
  emptyEl.hidden = total > 0;
  const problems = finished === total ? total - done : 0;
  countEl.textContent = total ? `${done} of ${total} done${problems ? ` · ${plural(problems, "problem")}` : ""}` : "";

  mount(
    list,
    queue.items.map((item) => {
      const status = STATUS[item.status];
      const thumb = item.photo?.thumb_url ?? previews.get(item.id);
      const progress = ["located", "no-location", "processing"].includes(item.status) ? 1 : item.progress;
      return el(
        "li",
        { class: "queue-item" },
        thumb
          ? el("img", { class: "queue-item__thumb", src: thumb, alt: "", onerror: (e) => e.target.replaceWith(el("span", { class: "queue-item__thumb" })) })
          : el("span", { class: "queue-item__thumb" }),
        el(
          "div",
          {},
          el("p", { class: "queue-item__name", title: item.name }, item.name, el("span", { class: "muted" }, ` · ${formatBytes(item.file.size)}`)),
          el("p", { class: `queue-item__status mono ${status.tone ?? ""}` }, icon(status.icon, 14), status.text(item)),
          el("div", { class: "progress", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(progress * 100), "aria-label": item.name }, progressBar(progress)),
        ),
      );
    }),
  );
}

// The bar width is set through the CSSOM (allowed by the CSP), not a style attribute.
function progressBar(fraction) {
  const bar = el("span");
  bar.style.width = `${Math.round(fraction * 100)}%`;
  return bar;
}

// Free the memory used by local previews when leaving the page.
window.addEventListener("pagehide", () => previews.forEach((url) => URL.revokeObjectURL(url)));
