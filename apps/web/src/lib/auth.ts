import "server-only";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { isAllowedSignInEmail } from "@scholar/config";
import { serverEnv } from "./server-env";
import { db } from "./db";

function createAuth() {
  const env = serverEnv();
  const demoSignIn = env.integrationsMode === "mock" && !env.isProduction;
  return betterAuth({
    appName: "Scholar AI",
    baseURL: env.appUrl,
    secret: env.authSecret,
    trustedOrigins: [env.appOrigin],
    database: prismaAdapter(db(), { provider: "postgresql" }),
    advanced: {
      cookiePrefix: "scholar",
      // Secure cookies whenever the app is served over https (local builds use loopback http).
      useSecureCookies: env.appUrl.startsWith("https://"),
      database: { generateId: "uuid" },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },
    rateLimit: { enabled: true, window: 60, max: 30 },
    // Synthetic demo accounts exist only in non-production mock mode. No self sign-up.
    emailAndPassword: { enabled: demoSignIn, disableSignUp: true },
    // Application sign-in requests identity scopes only. Google Tasks access is a separate,
    // later grant (Phase 2) and never piggybacks on sign-in.
    socialProviders: env.google.signInConfigured
      ? {
          google: {
            clientId: env.google.clientId!,
            clientSecret: env.google.clientSecret!,
            redirectURI: env.google.authRedirectUri,
            scope: ["openid", "email", "profile"],
          },
        }
      : {},
    account: {
      encryptOAuthTokens: true,
      accountLinking: { enabled: false },
    },
    user: {
      additionalFields: {
        // No default: null means "not chosen yet", and the app saves the browser zone.
        timezone: { type: "string", required: false, input: false },
      },
    },
    // Single owner: only the allowed address can create an account or start a session, so
    // removing an address from AUTH_ALLOWED_EMAILS also stops it signing in again.
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!isAllowedSignInEmail(env.authAllowedEmails, String(user.email ?? ""))) {
              throw new APIError("FORBIDDEN", { message: "This account is not allowed" });
            }
            return { data: user };
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const owner = await db().user.findUnique({
              where: { id: session.userId },
              select: { email: true },
            });
            if (!owner || !isAllowedSignInEmail(env.authAllowedEmails, owner.email)) {
              throw new APIError("FORBIDDEN", { message: "This account is not allowed" });
            }
            return { data: session };
          },
        },
      },
    },
    plugins: [nextCookies()],
  });
}

type Auth = ReturnType<typeof createAuth>;
const globalForAuth = globalThis as unknown as { __scholarAuth?: Auth };

export function auth(): Auth {
  if (!globalForAuth.__scholarAuth) globalForAuth.__scholarAuth = createAuth();
  return globalForAuth.__scholarAuth;
}
