import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { TodayDto } from "../src/shared/api";
import type { PeriodType } from "../src/shared/domain";
import { reviewOpenDate, reviewWindow, shiftPeriod } from "../src/shared/periods";
import {
  ALL_DAYS,
  answerStep,
  createUser,
  expect,
  getMe,
  getToday,
  TIME_ZONE,
  test,
} from "./helpers";

const openKinds = async (request: Parameters<typeof getToday>[0]) =>
  (await getToday(request)).openReviews.map((r) => r.periodType);

/** The period Today's card shows for a kind: the newest open one not done. */
function shownKey(today: TodayDto, type: PeriodType): string {
  const key = today.openReviews.find(
    (r) => r.periodType === type && r.status !== "done",
  )?.periodKey;
  if (!key) throw new Error(`Expected an open ${type} review`);
  return key;
}

/** "Friday 4 December" (with the year when it isn't this year). */
function longDate(iso: string, today: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(iso.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}),
    timeZone: "UTC",
  })
    .format(new Date(`${iso}T00:00:00Z`))
    .replace(",", "");
}

/**
 * What the skipped line says about the next period, worked out from the
 * clock (the test user's zone and every day working), so the assertion
 * holds whatever day the suite runs.
 */
function nextSentence(type: PeriodType, key: string, today: string): string {
  const next = shiftPeriod(type, key, 1);
  if (reviewWindow(type, next, TIME_ZONE, ALL_DAYS, Date.now()).state !== "not_open") {
    return "The next one is already open.";
  }
  const opens = reviewOpenDate(type, next, ALL_DAYS);
  if (opens <= today) return "The next one opens today at noon.";
  return `The next one opens ${longDate(opens, today)}.`;
}

const card = (page: Page, review: "Review the week" | "Review the month") =>
  page.locator("wa-card", { has: page.getByRole("button", { name: review }) });

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("skipping a week's review, with Undo, until the next week", async ({ page }) => {
  await createUser(page);
  // Last week's review is open all of this week, so there is always one.
  const before = await getToday(page.request);
  const key = shownKey(before, "week");

  await page.goto("/today");
  const reviewWeek = page.getByRole("button", { name: "Review the week" });
  await expect(reviewWeek).toBeVisible();
  // The card's own period, which may be last week's, names the button.
  const title = (await card(page, "Review the week").getByRole("heading").textContent()) ?? "";
  expect(title).toMatch(/^Week \d+ · /);

  const skip = page.getByRole("button", { name: `Skip the review of ${title}` });
  await skip.click();
  const line = page.locator(".tm-done-line", { hasText: `Skipped the review of ${title}` });
  await expect(line).toHaveText(
    new RegExp(
      `Skipped the review of ${escapeRe(title)}\\. ${escapeRe(nextSentence("week", key, before.date))}`,
    ),
  );
  await expect(line).toBeFocused();
  await expect(reviewWeek).toHaveCount(0);
  expect(await openKinds(page.request)).not.toContain("week");

  // Undo brings the card back, with focus on its Skip button.
  await line.getByRole("button", { name: "Undo" }).click();
  await expect(reviewWeek).toBeVisible();
  await expect(line).toHaveCount(0);
  await expect(skip).toBeFocused();
  expect(await openKinds(page.request)).toContain("week");

  // Skipped again, it stays skipped after a reload, without the Undo line.
  await skip.click();
  await expect(line).toBeFocused();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review the month" })).toBeVisible();
  await expect(line).toHaveCount(0);
  await expect(reviewWeek).toHaveCount(0);

  // The review itself is still there to write.
  await page.goto(`/review/week/${key}`);
  await expect(page.getByRole("heading", { name: "What went well this week?" })).toBeVisible();
});

test("skipping a month's review leaves the week's alone", async ({ page }) => {
  await createUser(page);
  // Last month's review stays open all of this month, so both kinds show.
  const before = await getToday(page.request);
  const key = shownKey(before, "month");
  await page.goto("/today");
  const reviewWeek = page.getByRole("button", { name: "Review the week" });
  const reviewMonth = page.getByRole("button", { name: "Review the month" });
  await expect(reviewWeek).toBeVisible();
  await expect(reviewMonth).toBeVisible();
  const title = (await card(page, "Review the month").getByRole("heading").textContent()) ?? "";
  expect(title).toMatch(/^[A-Z][a-z]+ \d{4}$/);

  await page.getByRole("button", { name: `Skip the review of ${title}` }).click();
  const monthly = page.locator(".tm-done-line", { hasText: `Skipped the review of ${title}` });
  await expect(monthly).toHaveText(
    new RegExp(
      `Skipped the review of ${escapeRe(title)}\\. ${escapeRe(nextSentence("month", key, before.date))}`,
    ),
  );
  await expect(monthly).toBeFocused();
  await expect(reviewMonth).toHaveCount(0);
  await expect(reviewWeek).toBeVisible();
  expect(await openKinds(page.request)).toEqual(expect.not.arrayContaining(["month"]));
  expect(await openKinds(page.request)).toContain("week");

  await page.reload();
  await expect(reviewWeek).toBeVisible();
  await expect(reviewMonth).toHaveCount(0);
  await expect(monthly).toHaveCount(0);
});

test("a skip that fails to save keeps the card", async ({ page }) => {
  await createUser(page);
  await page.route("**/api/reviews/*/*/skip", (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: "{}" }),
  );
  await page.goto("/today");
  const reviewWeek = page.getByRole("button", { name: "Review the week" });
  await expect(reviewWeek).toBeVisible();
  await card(page, "Review the week")
    .getByRole("button", { name: /^Skip the review of / })
    .click();
  await expect(
    page.locator("wa-toast-item", { hasText: "Couldn't skip that just now." }),
  ).toBeVisible();
  await expect(reviewWeek).toBeVisible();
  await expect(page.locator(".tm-done-line", { hasText: "Skipped" })).toHaveCount(0);
});

test("a toast shows its X under the production CSP, and the X closes it", async ({ page }) => {
  // Vite doesn't send public/_headers, so apply its connect-src here (plus
  // the dev server's own websocket): it decides which icons can load.
  const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  const connectSrc = /connect-src [^;]+/.exec(headers)?.[0];
  if (!connectSrc) throw new Error("no connect-src in public/_headers");
  await createUser(page);
  await page.route("**/today", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "content-security-policy": `${connectSrc} ws:` },
    });
  });
  await page.route("**/api/reviews/*/*/skip", (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: "{}" }),
  );
  await page.goto("/today");
  await card(page, "Review the week")
    .getByRole("button", { name: /^Skip the review of / })
    .click();

  const toast = page.locator("wa-toast-item", { hasText: "Couldn't skip that just now." });
  const close = toast.getByRole("button", { name: "Close" });
  // The path, not the svg: a <wa-icon> that hasn't loaded holds an empty svg.
  await expect(close.locator("wa-icon svg path")).toBeVisible();
  await close.click();
  await expect(toast).toHaveCount(0);
});

/* ── Optional reflections ─────────────────────────────────────────────── */

/** The quiet line at the bottom of Today that lists optional reflections. */
const alsoLine = (page: Page) => page.locator(".tm-also");

test("an optional evening: no card, a quiet link, and written anyway it closes the day", async ({
  page,
}) => {
  await createUser(page);

  // Turned off in Settings.
  await page.goto("/settings");
  await page
    .getByRole("region", { name: "Your routine" })
    .getByRole("switch", { name: "Evening reflection" })
    .click({ force: true }); // wa-switch hides its own input
  await expect.poll(async () => (await getMe(page.request)).settings.routine.evening).toBe(false);

  await page.goto("/today");
  const eveningHeading = page.getByRole("heading", { name: "Evening reflection" });
  // The morning leads whatever the hour; the evening has no card.
  await expect(page.getByRole("heading", { name: "Morning reflection" })).toBeVisible();
  await expect(eveningHeading).toHaveCount(0);
  const also = alsoLine(page);
  await expect(also).toHaveText("Also here when you want it: Evening reflection");
  // Plain links, not an announcement.
  await expect(also).not.toHaveAttribute("aria-live");
  await expect(also).not.toHaveAttribute("role");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Morning reflection" })).toBeVisible();
  await expect(eveningHeading).toHaveCount(0);

  await also.getByRole("link", { name: "Evening reflection" }).click();
  await expect(page).toHaveURL(/\/write\/evening$/);
  await answerStep(page, "What went well today?", "Cleared the review queue.");
  await answerStep(page, "What didn't go as you'd hoped?", "Lost an hour to a flaky test.");
  await answerStep(page, "What will you do differently tomorrow?", "Quarantine flaky tests first.");
  await expect(page.getByRole("heading", { name: "How did today feel?" })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("status")).toHaveText(
    /^(That's today\. Rest well\.|That's the week's last entry\. The review is open when you want it\.)$/,
  );
  await page.getByRole("main").getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(/\/today$/);

  // The finished evening shows its done line; the quiet link has gone.
  const done = page.locator(".tm-done-line", { hasText: "That's today. Rest well." });
  await expect(done).toBeVisible();
  await expect(done.getByRole("button", { name: "View" })).toBeVisible();
  await expect(eveningHeading).toHaveCount(0);
  await expect(alsoLine(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Morning reflection" })).toBeVisible();
  expect((await getToday(page.request)).evening?.status).toBe("done");
});

test("an optional weekly review: no card, no Skip, a quiet link to the review", async ({
  page,
}) => {
  await createUser(page, { settings: { routine: { weekly: false } } });
  // Last week's review is open all of this week, so there is always one.
  const key = shownKey(await getToday(page.request), "week");

  await page.goto("/today");
  // The monthly review is still part of the routine.
  await expect(page.getByRole("button", { name: "Review the month" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review the week" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Skip the review of Week/ })).toHaveCount(0);

  const link = alsoLine(page).getByRole("link", { name: /^Review of Week \d+$/ });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/review/week/${escapeRe(key)}$`));
  await expect(page.getByRole("heading", { name: "What went well this week?" })).toBeVisible();
});

test("nothing in the routine today: one quiet line, and everything as links", async ({ page }) => {
  await createUser(page, {
    settings: { routine: { morning: false, evening: false, weekly: false, monthly: false } },
  });
  await page.goto("/today");
  await expect(page.getByText("Nothing is waiting. Write when you'd like.")).toBeVisible();
  await expect(page.locator("wa-card.tm-today-card")).toHaveCount(0);
  const also = alsoLine(page);
  await expect(also).toContainText(
    "Also here when you want it: Morning reflection · Evening reflection · Review of Week",
  );
  await expect(also.getByRole("link", { name: /^Review of [A-Z][a-z]+ \d{4}$/ })).toBeVisible();
});
