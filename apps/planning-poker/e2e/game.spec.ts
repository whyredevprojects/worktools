// Game smoke test: the real Dungeon Standup plugin (plugins/dungeon-standup/kind.json) played by
// three people in one quick room, then in the voting-types editor's preview. Scenes move on as
// soon as everyone has voted (`closeWhen: all-answered`); one short narration scene is left to
// run out on its own. Screenshots go to $GAME_SHOTS (default: test-results/game-shots).
import { readFileSync } from "node:fs";
import { join as pathJoin } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { join as joinRoom, roomCode } from "./helpers";

const SHOTS =
  process.env["GAME_SHOTS"] ?? pathJoin(import.meta.dirname, "../test-results/game-shots");
const MANIFEST = readFileSync(
  pathJoin(import.meta.dirname, "../plugins/dungeon-standup/kind.json"),
  "utf8",
);

let errors: string[];

test.beforeEach(() => {
  errors = [];
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const prompt = (page: Page) => page.locator("app-ballot .prompt");
const hud = (page: Page) => page.getByTestId("script-hud");
/** Picks the option whose label contains `label`. */
const choose = (page: Page, label: string) =>
  page.locator("app-ballot wa-radio", { hasText: label }).click();
/** Every page shows the scene whose prompt contains `text`. */
async function allSee(pages: Page[], text: string, timeout?: number): Promise<void> {
  for (const page of pages) await expect(prompt(page)).toContainText(text, { timeout });
}

// Tagged @game: `pnpm exec playwright test --grep @game` runs only this
test.describe("game smoke: Dungeon Standup @game", () => {
  test("three people play the first scenes together", async ({ browser }) => {
    const code = roomCode();
    const enter = (name: string, deviceScaleFactor = 1) =>
      joinRoom(browser, code, name, errors, { context: { deviceScaleFactor } });
    const ann = await enter("Ann", 2);
    const bob = await enter("Bob");
    const cy = await enter("Cy");
    const all = [ann, bob, cy];

    await ann.getByRole("radio", { name: "Dungeon Standup", exact: true }).click();
    for (const page of all) {
      // The prompt has its variables filled in, the HUD shows them, and nobody presses Start
      await expect(prompt(page)).toContainText("HP 8, ☕ 2, tech debt 3.");
      await expect(prompt(page)).not.toContainText("{");
      await expect(hud(page)).toContainText("hp 8");
      await expect(hud(page)).toContainText("coffee 2");
      await expect(hud(page)).toContainText("debt 3");
      // script.show leaves the scratch variables out
      await expect(hud(page)).not.toContainText("dmg");
      await expect(hud(page)).not.toContainText("heads");
      await expect(page.getByTestId("kind-timer")).toBeVisible();
      await expect(page.getByTestId("start-kind-timer")).toHaveCount(0);
    }

    // Not everyone works from home: the party goes in
    await choose(ann, "Open the repo");
    await choose(bob, "Open the repo");
    await expect(prompt(cy)).toContainText("dungeon gate");
    await choose(cy, "Work from home");
    await allSee(all, "Three corridors");

    // The majority picks the docs wing (no tie, so no die decides): everyone follows
    await choose(ann, "The Docs Wing");
    await choose(bob, "The Docs Wing");
    await choose(cy, "The Bug Tracker");
    await allSee(all, "The Product Owner floats");
    // Mid-game the bar offers Restart game, never Reveal
    for (const page of all) {
      await expect(page.getByTestId("restart-game")).toBeVisible();
      await expect(page.getByRole("button", { name: "Reveal Votes" })).toHaveCount(0);
    }

    await Promise.all(all.map((page) => choose(page, "but why?")));
    await allSee(all, "Five whys later");
    for (const page of all) await expect(hud(page)).toContainText("coffee 4");
    await expect(prompt(ann)).toContainText("☕ 4.");

    // Nobody answers this narration scene: its 8 s countdown runs out, the default ("Brew
    // more") counts for everyone and its rule moves the room on (to the goblins: came via docs)
    await expect(ann.getByTestId("kind-timer")).toContainText(/0:0[5-8]/);
    const before = Date.now();
    await allSee(all, "3 Tech Debt Goblins", 15_000);
    expect(Date.now() - before).toBeGreaterThan(3_000);
    await expect(ann.getByTestId("kind-timer")).toContainText(/0:(40|3\d)/);
    await expect(ann.locator("app-voting-history")).toContainText("Dungeon: The Oracle");

    await ann.screenshot({ path: pathJoin(SHOTS, "game-scene.png") });
    await ann.setViewportSize({ width: 390, height: 844 });
    await expect(hud(ann)).toBeVisible();
    expect(await ann.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await ann.screenshot({ path: pathJoin(SHOTS, "game-scene-390.png") });

    // Three refactors slay three goblins
    await Promise.all(all.map((page) => choose(page, "Refactor")));
    await allSee(all, "single lint warning");
    for (const page of all) {
      await expect(hud(page)).toContainText("gold 5");
      await expect(hud(page)).toContainText("debt 0");
    }
  });

  test("the editor's preview plays the game", async ({ browser }) => {
    const context = await browser.newContext({ deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error" && !msg.text().includes("unload is not allowed")) {
        errors.push(msg.text());
      }
    });
    await signUp(page, "Dana");
    await page.goto("/voting-types/new");
    await page.locator("wa-textarea textarea").fill(MANIFEST);
    await expect(page.getByTestId("kind-check")).toContainText("Valid");
    const preview = page.getByTestId("kind-preview");
    await expect(preview.locator("app-ballot .prompt")).toContainText("HP 8, ☕ 2");
    await expect(preview.getByTestId("script-hud")).toContainText("hp 8");
    await expect(preview.getByTestId("preview-start-timer")).toHaveCount(0);

    // You and Ben answer (Ana always takes the first option): the scene closes on its own
    await choose(page, "Open the repo");
    await preview.getByRole("button", { name: "Answer for Ben" }).click();
    await preview.getByTestId("preview-next").click();
    await expect(preview.locator("app-ballot .prompt")).toContainText("Three corridors");
    await choose(page, "The Bug Tracker");
    await preview.getByRole("button", { name: "Answer for Ben" }).click();
    await expect(preview.getByTestId("preview-next")).toContainText("Goblins");
    await preview.getByTestId("preview-next").click();
    await expect(preview.locator("app-ballot .prompt")).toContainText("3 Tech Debt Goblins");
    await expect(preview.getByTestId("script-hud")).not.toContainText("dmg");
    await page.screenshot({ path: pathJoin(SHOTS, "editor-preview.png") });
    await context.close();
  });
});

/** Signs a new account up through the fake accounts service's local form. */
async function signUp(page: Page, name: string): Promise<void> {
  const email = `${name.toLowerCase()}-${roomCode().toLowerCase()}@example.com`;
  await page.goto("/api/auth/dev-login?next=%2F&mode=signup");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel(/^Name/).fill(name);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("/");
}
