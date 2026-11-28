const configuredApiUrl =
  process.env.NEXT_PUBLIC_API_URL ??
  (process.env.NODE_ENV === "production" ? "" : "http://localhost:4000");

export const apiBaseUrl = configuredApiUrl.replace(/\/$/, "");
