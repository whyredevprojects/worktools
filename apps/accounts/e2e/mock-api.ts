import type { Page, Route } from "@playwright/test";

/**
 * A stand-in for the accounts Worker's HTTP API (plan 16.8), answering from
 * the page's own requests so the login pages can be tested alone.
 */
export interface MockUser {
  id: string;
  email: string;
  name: string;
}

export interface MockOptions {
  user?: MockUser | null;
  /** The code verifyCode accepts; anything else is INVALID_OTP. */
  code?: string;
  /** Error for the next send: [status, code, message]. */
  sendError?: [number, string, string] | null;
  /** confirm-link's answer. */
  confirm?: { email: string; redirect: string } | [number, string, string];
  google?: boolean;
  passkeys?: boolean;
  turnstileSiteKey?: string | null;
  /** Never answer /api/auth/session (the handoff waits). */
  holdSession?: boolean;
  /** Hold /api/continue (the handoff stays on screen) until released. */
  holdContinue?: boolean;
  /** The account's passkeys (GET /api/auth/passkey/list). */
  passkeyList?: MockPasskey[];
  /** False: adding a passkey or connecting Google first needs an email code. */
  fresh?: boolean;
  /** The connected Google account (GET /api/auth/google); needs `google`. */
  googleAccount?: { email: string | null; connectedAt: number } | null;
}

export interface MockPasskey {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  synced: boolean;
  credentialId: string;
  userHandle: string | null;
}

const DAY = 24 * 60 * 60 * 1000;

/** Two passkeys as the account page would list them. */
export function samplePasskeys(now: number = Date.now()): MockPasskey[] {
  return [
    {
      id: "pk1",
      name: "iCloud Keychain",
      createdAt: now - 40 * DAY,
      // Two hours ago, but never before today's local midnight: the account page says "today"
      lastUsedAt: Math.max(now - 2 * 60 * 60 * 1000, new Date(now).setHours(0, 0, 0, 0)),
      synced: true,
      credentialId: "Y3JlZC0x",
      userHandle: "aGFuZGxlLTE",
    },
    {
      id: "pk2",
      name: "YubiKey 5 NFC",
      createdAt: now - 12 * DAY,
      lastUsedAt: null,
      synced: false,
      credentialId: "Y3JlZC0y",
      userHandle: "aGFuZGxlLTI",
    },
  ];
}

export interface MockApi {
  requests: { method: string; path: string; body: unknown }[];
  /** The last /api/continue navigation's return_to, if any. */
  continuedTo(): string | null;
  setUser(user: MockUser | null): void;
}

const APPS: Record<string, { id: string; name: string; accent: string; accentText: string }> = {
  "http://localhost:5174": {
    id: "tidemark",
    name: "Tidemark",
    accent: "#487a5a",
    accentText: "#356246",
  },
  "https://tidemark.deskdrawer.work": {
    id: "tidemark",
    name: "Tidemark",
    accent: "#487a5a",
    accentText: "#356246",
  },
  "https://poker.deskdrawer.work": {
    id: "poker",
    name: "Planning Poker",
    accent: "#4f46e5",
    accentText: "#4f46e5",
  },
};
const HOME = { id: "home", name: "Desk Drawer", accent: "#b5832a", accentText: "#7d5510" };

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

function error(route: Route, [status, code, message]: [number, string, string]) {
  return json(route, { error: { code, message } }, status);
}

export async function mockApi(page: Page, options: MockOptions = {}): Promise<MockApi> {
  let user = options.user ?? null;
  let continued: string | null = null;
  let passkeys = [...(options.passkeyList ?? [])];
  // A sign-in code starts a fresh session.
  let fresh = options.fresh ?? true;
  let googleAccount = options.googleAccount ?? null;
  const requests: MockApi["requests"] = [];
  /** Where "Google" is: a page of the mock that says so. */
  const googlePage = (from: string) => `${from}/api/__google`;

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.postData() ? (JSON.parse(request.postData() ?? "{}") as unknown) : null;
    requests.push({ method: request.method(), path: url.pathname, body });
    const b = (body ?? {}) as Record<string, unknown>;

    switch (url.pathname) {
      case "/api/config": {
        const returnTo = url.searchParams.get("return_to");
        let app = HOME;
        try {
          app = (returnTo && APPS[new URL(returnTo).origin]) || HOME;
        } catch {}
        return json(route, {
          turnstileSiteKey: options.turnstileSiteKey ?? null,
          google: options.google ?? false,
          passkeys: options.passkeys ?? false,
          app,
          returnTo: app === HOME ? "http://localhost:5172/" : returnTo,
        });
      }
      case "/api/auth/session":
        if (options.holdSession) return;
        return json(route, { user });
      case "/api/auth/sign-in/magic-link":
        if (options.sendError) return error(route, options.sendError);
        return json(route, { status: true });
      case "/api/auth/sign-in/email-otp":
        if (b.otp === (options.code ?? "419237")) {
          user = { id: "u1", email: String(b.email), name: user?.name ?? "" };
          fresh = true;
          return json(route, { email: b.email });
        }
        return error(route, [400, "INVALID_OTP", "Invalid OTP"]);
      case "/api/auth/confirm-link": {
        const answer = options.confirm ?? {
          email: "ada@example.com",
          redirect: "https://tidemark.deskdrawer.work/",
        };
        if (Array.isArray(answer)) return error(route, answer);
        user = { id: "u1", email: answer.email, name: "Ada" };
        return json(route, answer);
      }
      case "/api/auth/sign-out":
        user = null;
        return json(route, { ok: true });
      case "/api/auth/revoke-sessions":
        user = null;
        return json(route, { status: true });
      case "/api/auth/update-user":
        if (!user) return error(route, [401, "unauthorized", "Please sign in"]);
        user = { ...user, name: String(b.name) };
        return json(route, { user });
      case "/api/auth/passkey/generate-authenticate-options":
        return json(route, {
          challenge: "bW9jay1jaGFsbGVuZ2U",
          rpId: "localhost",
          allowCredentials: [],
          userVerification: "required",
          timeout: 300000,
        });
      case "/api/auth/passkey/list":
        if (!user) return error(route, [401, "unauthorized", "Please sign in"]);
        return json(route, { passkeys, fresh, rpId: "localhost" });
      case "/api/auth/passkey/generate-register-options":
        if (!user) return error(route, [401, "unauthorized", "Please sign in"]);
        if (!fresh) {
          return error(route, [403, "SESSION_NOT_FRESH", "Session is not fresh"]);
        }
        return error(route, [500, "internal", "Not mocked"]);
      case "/api/auth/passkey/rename": {
        const found = passkeys.find((p) => p.id === b.id);
        if (!user || !found) return error(route, [404, "not_found", "Not found"]);
        const renamed = { ...found, name: String(b.name) };
        passkeys = passkeys.map((p) => (p.id === found.id ? renamed : p));
        return json(route, { passkey: renamed });
      }
      case "/api/auth/passkey/delete": {
        const found = passkeys.find((p) => p.id === b.id);
        if (!user || !found) return error(route, [404, "not_found", "Not found"]);
        passkeys = passkeys.filter((p) => p.id !== found.id);
        return json(route, {
          ok: true,
          credentialId: found.credentialId,
          userHandle: found.userHandle,
        });
      }
      case "/api/auth/sign-in/social":
        if (!options.google) return error(route, [404, "not_found", "Not found"]);
        return json(route, { url: googlePage(url.origin) });
      case "/api/auth/google":
        if (!options.google) return error(route, [404, "not_found", "Not found"]);
        if (!user) return error(route, [401, "unauthorized", "Please sign in"]);
        return json(route, { account: googleAccount, fresh });
      case "/api/auth/google/link":
        if (!options.google) return error(route, [404, "not_found", "Not found"]);
        if (!user) return error(route, [401, "unauthorized", "Please sign in"]);
        if (!fresh) return error(route, [403, "SESSION_NOT_FRESH", "Confirm it's you first."]);
        return json(route, { url: googlePage(url.origin) });
      case "/api/auth/google/unlink":
        if (!options.google || !user || !googleAccount) {
          return error(route, [404, "not_found", "Not found"]);
        }
        googleAccount = null;
        return json(route, { ok: true });
      case "/api/__google":
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          body: "<!doctype html><title>Google</title><h1>Choose an account</h1>",
        });
      case "/api/continue":
        continued = url.searchParams.get("return_to");
        if (options.holdContinue) return; // never answered: the page stays put
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          body: "<!doctype html><title>Arrived</title><h1>Arrived</h1>",
        });
      default:
        return error(route, [404, "not_found", "Not found"]);
    }
  });

  return {
    requests,
    continuedTo: () => continued,
    setUser(next) {
      user = next;
    },
  };
}
