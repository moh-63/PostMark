// Sign in, create account, confirm email, reset password: one page with a
// mode switch (PAGES.md), using Cognito through aws-amplify/auth.
import "../base.js";
import * as auth from "../auth.js";
import { el, mount, param } from "../dom.js";
import { wordmark } from "../layout.js";

const root = document.getElementById("auth");
let email = "";
// Kept in memory only (never in storage) between "create account" and
// "confirm email", so the user is signed in straight after confirming.
let pendingPassword = null;

/** Only same-site paths: a crafted ?next=https://evil.example must not redirect off-site. */
function nextUrl() {
  const next = param("next");
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "trips.html";
}

if (await auth.isSignedIn()) window.location.replace(nextUrl());

// Cognito error names -> messages a person can act on.
const MESSAGES = {
  NotAuthorizedException: "Wrong email or password.",
  UserNotFoundException: "Wrong email or password.",
  UsernameExistsException: "An account with this email already exists. Sign in instead.",
  InvalidPasswordException: "Use at least 10 characters.",
  CodeMismatchException: "That code is not right. Check the email and try again.",
  ExpiredCodeException: "That code has expired. Send a new one.",
  LimitExceededException: "Too many attempts. Wait a few minutes and try again.",
  TooManyRequestsException: "Too many attempts. Wait a few minutes and try again.",
};
const messageFor = (error) => MESSAGES[error.name] ?? error.message ?? "Something went wrong.";

const field = (label, input) =>
  el("label", { class: "field" }, el("span", { class: "field__label" }, label), el("input", { class: "input", required: true, ...input }));

const emailField = () => field("Email", { type: "email", name: "email", autocomplete: "email", value: email, placeholder: "you@example.com" });

function render({ title, accent, intro, fields, submit, onSubmit, footer }) {
  const error = el("p", { class: "form-error", role: "alert" });
  const button = el("button", { class: "btn btn--primary btn--block", type: "submit" }, submit);
  const form = el("form", { novalidate: false }, ...fields, error, button);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    if (values.email) email = values.email.trim();
    button.disabled = true;
    error.textContent = "";
    try {
      await onSubmit(values);
    } catch (e) {
      error.textContent = messageFor(e);
    } finally {
      button.disabled = false;
    }
  });

  mount(root, wordmark(), el("h1", {}, title, " ", el("em", {}, accent)), el("p", { class: "muted" }, intro), form, el("div", { class: "auth__switch" }, ...footer));
  form.querySelector("input")?.focus();
}

const switchTo = (label, mode) => el("button", { class: "link-btn", type: "button", onclick: () => show(mode) }, label);

async function finishSignIn(result) {
  const step = result.nextStep?.signInStep;
  if (step === "CONFIRM_SIGN_UP") {
    await auth.resendCode(email);
    return show("confirm");
  }
  if (step !== "DONE") throw new Error("This account needs a step this app does not support yet.");
  window.location.assign(nextUrl());
}

const MODES = {
  signin: () =>
    render({
      title: "Welcome",
      accent: "back.",
      intro: "Sign in to pick up your journal where you left it.",
      fields: [emailField(), field("Password", { type: "password", name: "password", autocomplete: "current-password" })],
      submit: "Sign in",
      onSubmit: async ({ password }) => finishSignIn(await auth.signIn(email, password)),
      footer: [
        el("div", { class: "row-between" }, el("span", {}, "New to PostMark? ", switchTo("Create an account", "signup")), switchTo("Forgot password?", "forgot")),
      ],
    }),

  signup: () =>
    render({
      title: "Start your",
      accent: "journal.",
      intro: "Free. Your photos and their locations stay private.",
      fields: [
        emailField(),
        field("Password", { type: "password", name: "password", autocomplete: "new-password", minlength: 10 }),
        el("p", { class: "form-note" }, "At least 10 characters. A short phrase is easy to remember."),
      ],
      submit: "Create account",
      onSubmit: async ({ password }) => {
        const result = await auth.signUp(email, password);
        pendingPassword = password;
        if (result.nextStep?.signUpStep === "CONFIRM_SIGN_UP") return show("confirm");
        finishSignIn(await auth.signIn(email, password));
      },
      footer: [el("span", {}, "Already have an account? ", switchTo("Sign in", "signin"))],
    }),

  confirm: () =>
    render({
      title: "Check your",
      accent: "inbox.",
      intro: `We sent a 6-digit code to ${email || "your email"}.`,
      fields: [
        email ? null : emailField(),
        field("Code", { name: "code", inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9]{6}" }),
      ],
      submit: "Confirm email",
      onSubmit: async ({ code }) => {
        await auth.confirmSignUp(email, code.trim());
        const password = pendingPassword;
        pendingPassword = null;
        if (password) return finishSignIn(await auth.signIn(email, password));
        show("signin");
      },
      footer: [
        el("button", { class: "link-btn", type: "button", onclick: () => auth.resendCode(email) }, "Send a new code"),
      ],
    }),

  forgot: () =>
    render({
      title: "Reset your",
      accent: "password.",
      intro: "We'll email you a code to set a new one.",
      fields: [emailField()],
      submit: "Send code",
      onSubmit: async () => {
        await auth.resetPassword(email);
        show("reset");
      },
      footer: [switchTo("Back to sign in", "signin")],
    }),

  reset: () =>
    render({
      title: "Choose a new",
      accent: "password.",
      intro: `Enter the code we sent to ${email}.`,
      fields: [
        field("Code", { name: "code", inputmode: "numeric", autocomplete: "one-time-code" }),
        field("New password", { type: "password", name: "password", autocomplete: "new-password", minlength: 10 }),
      ],
      submit: "Set password",
      onSubmit: async ({ code, password }) => {
        await auth.confirmResetPassword(email, code.trim(), password);
        finishSignIn(await auth.signIn(email, password));
      },
      footer: [switchTo("Back to sign in", "signin")],
    }),
};

function show(mode) {
  (MODES[mode] ?? MODES.signin)();
}

show(param("mode") ?? "signin");
