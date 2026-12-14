import "../base.js";
import { api } from "../api.js";
import { currentEmail, requireUser, signOut } from "../auth.js";
import { el, mount } from "../dom.js";
import { fillIcons, renderAppBar } from "../layout.js";

await requireUser();
renderAppBar("account");
fillIcons();

currentEmail().then((email) => {
  document.getElementById("email").textContent = email;
});

api.listTrips().then(({ trips, stats }) => {
  const stat = (value, one, many) => el("div", {}, el("strong", {}, value), el("span", { class: "mono" }, value === 1 ? one : many));
  mount(
    document.getElementById("stats"),
    stat(trips.length, "Trip", "Trips"),
    stat(stats.photos, "Photo", "Photos"),
    stat(stats.cities, "City", "Cities"),
    stat(stats.countries, "Country", "Countries"),
  );
});

document.getElementById("sign-out").addEventListener("click", async () => {
  await signOut();
  window.location.assign("index.html");
});

// Deleting needs the word typed out: a deliberate step for an action that
// cannot be undone (and that a stray click must never trigger).
const form = document.getElementById("delete-form");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = document.getElementById("delete-error");
  const button = form.querySelector("button");
  if (new FormData(form).get("confirm") !== "DELETE") {
    error.textContent = "Type DELETE in capitals to confirm.";
    return;
  }
  button.disabled = true;
  error.textContent = "";
  try {
    await api.deleteAccount(); // files, records and the sign-in itself
    await signOut().catch(() => {}); // the user no longer exists; clear local tokens
    window.location.assign("index.html");
  } catch (e) {
    error.textContent = e.message;
    button.disabled = false;
  }
});
