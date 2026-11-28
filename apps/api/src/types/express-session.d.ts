import "express-session";

declare module "express-session" {
  interface SessionData {
    oauthState?: string;
    oauthNonce?: string;
    slackOauthState?: string;
    userId?: string;
  }
}
