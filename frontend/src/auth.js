// Sign-in with Cognito through aws-amplify/auth (only the auth module).
// Amplify does the SRP protocol (the password never leaves the browser in a
// form that could be replayed), stores the tokens and refreshes them.
import { Amplify } from "aws-amplify";
import * as cognito from "aws-amplify/auth";
import { config } from "./config.js";

Amplify.configure({
  Auth: {
    Cognito: {
      userPoolId: config.userPoolId,
      userPoolClientId: config.userPoolClientId,
      loginWith: { email: true },
    },
  },
});

/** The access token for the API, refreshed by Amplify when needed; null if signed out. */
export async function accessToken() {
  try {
    const session = await cognito.fetchAuthSession();
    return session.tokens?.accessToken?.toString() ?? null;
  } catch {
    return null;
  }
}

export async function isSignedIn() {
  return (await accessToken()) !== null;
}

/** Call at the top of every private page: sends signed-out visitors to sign in. */
export async function requireUser() {
  if (await isSignedIn()) return;
  const next = window.location.pathname + window.location.search;
  window.location.replace(`login.html?next=${encodeURIComponent(next)}`);
  // Never resolve: the page script stops here quietly while the browser
  // navigates away (throwing would log an uncaught error on every redirect).
  await new Promise(() => {});
}

export async function currentEmail() {
  const attributes = await cognito.fetchUserAttributes();
  return attributes.email ?? "";
}

export const signIn = (email, password) => cognito.signIn({ username: email, password });

export const signUp = (email, password) =>
  cognito.signUp({ username: email, password, options: { userAttributes: { email } } });

export const confirmSignUp = (email, code) =>
  cognito.confirmSignUp({ username: email, confirmationCode: code });

export const resendCode = (email) => cognito.resendSignUpCode({ username: email });

export const resetPassword = (email) => cognito.resetPassword({ username: email });

export const confirmResetPassword = (email, code, password) =>
  cognito.confirmResetPassword({ username: email, confirmationCode: code, newPassword: password });

export const signOut = () => cognito.signOut();
