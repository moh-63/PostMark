// Settings baked in at build time from .env.local (see .env.example).
// All of these are public: they identify the API and the sign-in pool,
// they do not grant access. Access needs a user's token.
export const APP_NAME = "PostMark"; // one place, the name may change

export const config = {
  apiUrl: import.meta.env.VITE_API_URL,
  userPoolId: import.meta.env.VITE_USER_POOL_ID,
  userPoolClientId: import.meta.env.VITE_USER_POOL_CLIENT_ID,
};
