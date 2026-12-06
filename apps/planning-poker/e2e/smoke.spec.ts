// Smoke test of the room, for point voting and for every plugin kind in plugins/: whatever a
// kind declares, the room around it (header, participants, action bar) must stay in place and
// a round must be playable to the end. The kinds are read from their manifests, so a new
// plugin kind is covered without touching this file.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { KindDef, SettingField } from "../src/app/shared/kind";

const pluginsDir = join(import.meta.dirname, "../plugins");
const kinds = readdirSync(pluginsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(
    (entry) =>
      JSON.parse(readFileSync(join(pluginsDir, entry.name, "kind.json"), "utf8")) as KindDef,
  );

const roomCode = () =>
  Array.from({ length: 6 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ"[Math.floor(Math.random() * 24)]).join(
    "",
  );

let errors: string[];

/** Opens a fresh quick room as "Ann" and waits until it is connected. */
async function openRoom(page: Page): Promise<void> {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    // Chromium's complaint about a dependency's `unload` listener is not ours to fix
    if (msg.type() === "error" && !msg.text().includes("unload is not allowed")) {
      errors.push(msg.text());
    }
  });
  await page.addInitScript(() => localStorage.setItem("pp-name", "Ann"));
  await page.goto(`/room/${roomCode()}`);
  await expect(page.getByRole("radio", { name: "Point voting" })).toBeEnabled();
}

/** The parts of the room no kind may displace. */
async function expectRoomIntact(page: Page): Promise<void> {
  await expect(page.locator("app-session-header")).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Voting type" })).toBeVisible();
  await expect(page.locator('wa-input[placeholder="Story name (optional)"]')).toBeVisible();
  await expect(page.getByRole("heading", { name: "Participants" })).toBeVisible();
  await expect(page.locator("app-participants-list .participant")).toHaveCount(1);
  await expect(page.locator("app-action-bar wa-card")).toBeVisible();
  // Nothing may make the page scroll sideways
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function fillIn(page: Page, field: SettingField): Promise<void> {
  const form = page.locator("app-kind-settings");
  if (field.type === "list") {
    for (let i = 0; i < field.min; i++) {
      // The placeholder sits on the component and on the input inside it: take the input
      await form.locator(`input[placeholder="${field.label} ${i + 1}"]`).fill(`Choice ${i + 1}`);
    }
  } else if (field.type !== "checkbox" && !field.optional) {
    await form.getByLabel(field.label, { exact: true }).fill("Sample");
  }
}

/** The ballot's controls, whichever widget the kind uses. */
const ballotOptions = (page: Page, kind: Pick<KindDef, "ballot">): Locator =>
  page.locator(kind.ballot === "cards" ? "app-ballot wa-button.poker-card" : "app-ballot wa-radio");

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test("point voting: a round from vote to new round", async ({ page }) => {
  await openRoom(page);
  await expectRoomIntact(page);
  await expect(ballotOptions(page, { ballot: "cards" })).toHaveCount(12);
  // Every plugin kind is on offer next to point voting, with no toggle to show them
  await expect(page.getByRole("radio")).toHaveCount(1 + kinds.length);

  await page.locator("app-ballot").getByRole("button", { name: "5", exact: true }).click();
  await expect(page.getByText("All votes in!")).toBeVisible();
  await page.getByRole("button", { name: "Reveal Votes" }).click();
  await expect(page.locator("app-action-bar")).toContainText("Avg: 5");
  await expect(page.locator("app-voting-history")).toContainText("Avg: 5");
  // Recorded like every kind's round
  await expect(page.locator("app-voting-history")).toContainText("Point voting");
  await expectRoomIntact(page);

  await page.getByRole("button", { name: "New Round" }).click();
  await expect(page.getByText("Waiting for votes… (0/1)")).toBeVisible();
});

for (const kind of kinds) {
  test(`plugin kind: ${kind.title} (${kind.id})`, async ({ page }) => {
    await openRoom(page);
    const pick = page.getByRole("radio", { name: kind.title, exact: true });
    await pick.click();
    await expect(pick).toHaveAttribute("aria-checked", "true");
    await expectRoomIntact(page);

    for (const field of kind.settings ?? []) await fillIn(page, field);
    const options = ballotOptions(page, kind);
    await expect(options).not.toHaveCount(0);
    if (Array.isArray(kind.options)) await expect(options).toHaveCount(kind.options.length);
    // A kind with a countdown: the ballot opens once someone starts it (or the server does)
    if (kind.timer && !kind.timer.autostart) await page.getByTestId("start-kind-timer").click();
    // `closeWhen: { all }` closes once everyone chose that one option
    const close = kind.closeWhen;
    const closing =
      typeof close === "object" && Array.isArray(kind.options)
        ? kind.options.findIndex((o) => o.value === close.all)
        : 0;
    await options.nth(closing).click();

    if (kind.closeWhen) {
      // Everyone (one person) has answered: the server closes the round by itself
      // A game moves on to its next scene (e2e/game.spec.ts plays one)
      const moved =
        kind.next || kind.script?.scenes
          ? page.locator("app-ballot")
          : page.getByRole("button", { name: "New Round" });
      await expect(moved).toBeVisible();
      await expect(pick).toHaveAttribute("aria-checked", "true");
    } else {
      await expect(page.getByText("All votes in!")).toBeVisible();
      await page.getByRole("button", { name: "Reveal Votes" }).click();
      await expect(page.getByRole("button", { name: "New Round" })).toBeVisible();
      if (kind.record !== false) {
        await expect(page.locator("app-voting-history")).toContainText(kind.title);
      }
    }
    await expectRoomIntact(page);

    // Back to point voting: the room is as it was
    await page.getByRole("radio", { name: "Point voting" }).click();
    await expect(ballotOptions(page, { ballot: "cards" })).toHaveCount(12);
    await expectRoomIntact(page);

    // And on a phone, with the kind's round in the history
    await page.setViewportSize({ width: 390, height: 844 });
    await expectRoomIntact(page);
  });
}

// --- A saved voting type in a team (docs/planning-poker/custom-kinds-ux.md) ---

/** Collects the page's errors for the afterEach check. */
function watchErrors(page: Page): void {
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().includes("unload is not allowed")) {
      errors.push(msg.text());
    }
  });
}

/** Signs a new account up through the fake accounts service's local form. */
async function signUp(page: Page, name: string): Promise<void> {
  const email = `${name.toLowerCase()}-${roomCode().toLowerCase()}@example.com`;
  await page.goto("/api/auth/dev-login?next=%2F&mode=signup");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel(/^Name/).fill(name);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("/");
}

/** A same-origin API call from the page (writes must come from the app). */
function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(`/api${path}`, {
        method,
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: res.status === 204 ? null : await res.json() };
    },
    { method, path, body },
  ) as Promise<T>;
}

test("a creator saves a voting type, turns it on for a team; a member votes with it", async ({
  browser,
}) => {
  errors = [];
  const creatorContext = await browser.newContext();
  const memberContext = await browser.newContext();
  const creator = await creatorContext.newPage();
  const member = await memberContext.newPage();
  watchErrors(creator);
  watchErrors(member);

  // The creator makes a team: they are its owner
  await signUp(creator, "Dana");
  const teamName = `E2E ${roomCode()}`;
  const created = await api<{ body: { team: { id: string }; invite: { token: string } } }>(
    creator,
    "POST",
    "/teams",
    { name: teamName },
  );
  const { team, invite } = created.body;

  // ...saves a voting type in the editor...
  const title = `Fit ${roomCode()}`;
  const manifest = {
    schema: 1,
    id: "fit-check",
    title,
    prompt: "Does it fit?",
    options: [
      { value: "fits", label: "Fits", icon: "🟢" },
      { value: "no", label: "Doesn't fit", icon: "🔴" },
    ],
    ballot: "radios",
    visibility: "hidden",
    results: { layout: "per-person", stat: "mode" },
  };
  await creator.goto("/voting-types/new");
  await creator
    .locator("wa-textarea textarea")
    .fill(`\`\`\`json\n${JSON.stringify(manifest)}\n\`\`\``);
  await expect(creator.getByTestId("kind-check")).toContainText("Valid · radios · 2 options");
  await expect(creator.getByTestId("kind-preview")).toContainText("Does it fit?");
  await creator.getByRole("button", { name: "Save" }).click();
  await creator.waitForURL(/\/voting-types\/custom-[0-9a-f]{20}$/);
  const kindId = creator.url().split("/").at(-1) ?? "";

  // ...and turns it on for the team in the Teams dialog that opens
  const toggle = creator.getByRole("switch", { name: teamName });
  await expect(toggle).not.toBeChecked();
  // The switch's own input sits under its thumb: click the element around it
  await creator.locator("wa-switch", { hasText: teamName }).click();
  await expect(toggle).toBeChecked();
  await expect(creator.getByText(`On in ${teamName}.`)).toBeVisible();
  await creator.getByRole("button", { name: "Done" }).click();

  // A member joins and votes with it in a team room
  await signUp(member, "Max");
  await api(member, "POST", "/invites/accept", { token: invite.token });
  const detail = await api<{ body: { rooms: { id: string }[] } }>(
    member,
    "GET",
    `/teams/${team.id}`,
  );
  const roomId = detail.body.rooms[0]?.id ?? "";
  await member.goto(`/team/${team.id}/room/${roomId}`);
  await member.getByRole("button", { name: "Start session" }).click();
  const pick = member.getByRole("radio", { name: new RegExp(title) });
  await expect(pick).toContainText("Custom");
  await pick.click();
  await expect(pick).toHaveAttribute("aria-checked", "true");
  await member.locator("app-ballot wa-radio").first().click();
  await expect(member.getByText("All votes in!")).toBeVisible();
  await member.getByRole("button", { name: "Reveal Votes" }).click();
  await expect(member.locator("app-voting-history")).toContainText(title);

  // The member can't edit it: the editor says not found, and the API answers 404
  await member.goto(`/voting-types/${kindId}`);
  await expect(member.getByText("Voting type not found")).toBeVisible();
  // (from outside the page, which would log the 404 as an error)
  const origin = new URL(member.url()).origin;
  const put = await memberContext.request.put(`/api/kinds/${kindId}`, {
    headers: { origin },
    data: { manifest },
  });
  expect(put.status()).toBe(404);

  await creatorContext.close();
  await memberContext.close();
});
