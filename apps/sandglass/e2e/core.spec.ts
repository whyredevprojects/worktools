/**
 * The core path, end to end in one user's day: sign up, onboarding, clock
 * in (started earlier), lunch, step out with a new tag, back, done, and the
 * timesheet's Copy hours giving decimal hours for today.
 */

import { diffDays } from "@workspace/dates";
import type { WorkDayDto } from "../src/shared/api/common";
import type { NowDto } from "../src/shared/api/now";
import { payPeriodContaining } from "../src/shared/domain";
import type { UpdateSettingsInput } from "../src/shared/schemas/settings";
import {
  api,
  everyDayFrom,
  expect,
  getMe,
  newUser,
  signInThroughUi,
  TIME_ZONE,
  test,
} from "./helpers";

/**
 * Nine hours every day from this hour, so the path reads the same on any
 * weekday and Done for today still leaves early.
 */
const EVERY_DAY = { timeZone: TIME_ZONE, ...everyDayFrom(0, 540) } as UpdateSettingsInput;

async function today(page: import("@playwright/test").Page): Promise<WorkDayDto> {
  const now = await api<NowDto>(page.request, "GET", "/now");
  const day = now.week.find((d) => d.date === now.today);
  if (!day) throw new Error("today missing");
  return day;
}

test("sign up → onboarding → a day of punches → Copy hours in decimals", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const user = newUser("core");

  /* Sign up from the landing page (the login page's sign-up variant; the dev form here). */
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Clock in. The hours are yours." })).toBeVisible();
  await page.getByRole("link", { name: "Start the clock" }).click();
  await expect(page).toHaveURL(/\/api\/auth\/dev-login\?next=%2F&mode=signup$/);
  await signInThroughUi(page, user);

  /* Onboarding: schedule, pay period, reminders (left off). */
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByRole("heading", { name: "Your working week" })).toBeVisible();
  await expect(page.getByText("Week total 40:00")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Your timesheet period" })).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Reminders" })).toBeVisible();
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page).toHaveURL(/\/now$/);
  const me = await getMe(page.request);
  expect(me.user).toMatchObject({ email: user.email, name: user.name });
  expect(me.settings.onboardedAt).not.toBeNull();

  // Make today a nine-hour day with a paid lunch whatever the weekday.
  await api(page.request, "PATCH", "/settings", EVERY_DAY);
  const lunch = me.allowances.find((a) => a.builtin === "lunch");
  if (!lunch) throw new Error("no Lunch allowance");
  await api(page.request, "PATCH", `/allowances/${lunch.id}`, {
    weekdays: [1, 2, 3, 4, 5, 6, 7],
  });
  await page.reload();

  /* Clock in, started 30 minutes ago. */
  const hero = page.getByRole("region", { name: "Today's hours" });
  await expect(hero).toContainText("all yours");
  await page.getByRole("button", { name: "Started earlier" }).click();
  await page.getByRole("button", { name: /^30 minutes ago/ }).click();
  await expect(hero).toHaveAttribute("data-state", "working");
  await expect(hero).toContainText("On it since");
  await expect.poll(async () => (await today(page)).segments.length).toBe(1);

  /* Lunch, then back. */
  await page.getByRole("button", { name: "Lunch", exact: true }).click();
  await expect(hero).toHaveAttribute("data-state", "lunch");
  await page.getByRole("button", { name: "Back to work" }).click();
  await expect(hero).toHaveAttribute("data-state", "working");
  // The one paid lunch is used: the button is gone.
  await expect(page.getByRole("button", { name: "Step out" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Lunch", exact: true })).toHaveCount(0);
  await expect.poll(async () => (await today(page)).absences.map((a) => a.kind)).toEqual(["lunch"]);

  /* Step out with a tag made on the spot, then back. */
  await page.getByRole("button", { name: "Step out" }).click();
  const sheet = page.locator("wa-drawer[open]").filter({ hasText: "Why did you step out?" });
  await expect(sheet.getByRole("radiogroup", { name: "Reason" })).toBeVisible();
  await sheet.getByRole("button", { name: "New tag" }).click();
  await sheet.getByLabel("New tag").fill("Dentist");
  await sheet.getByRole("button", { name: "Add" }).click();
  await expect(sheet.getByRole("radio", { name: "Dentist" })).toBeChecked();
  await sheet.getByLabel("Why?").fill("check-up");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("wa-drawer[open]")).toHaveCount(0);
  await expect
    .poll(async () => (await today(page)).absences.find((a) => a.kind === "away")?.note ?? null)
    .toBe("check-up");
  expect((await today(page)).absences.find((a) => a.kind === "away")?.tagId).not.toBeNull();
  await page.getByRole("button", { name: "Back to work" }).click();
  await expect(hero).toHaveAttribute("data-state", "working");

  /* Done for today; leaving early is optional, so skip it. */
  await page.getByRole("button", { name: "Done for today" }).click();
  const early = page.locator("wa-drawer[open]").filter({ hasText: "Leaving early?" });
  await expect(early.getByRole("radiogroup", { name: "Reason" })).toBeVisible();
  await early.getByRole("button", { name: "Skip" }).click();
  await expect(hero).toContainText("Wrapped for today");
  const day = await today(page);
  expect(day.closedAt).not.toBeNull();
  expect(day.segments).toHaveLength(3);
  expect(day.segments.every((s) => s.end !== null)).toBe(true);

  /* Timesheet: today's cell and Copy hours are decimal hours. */
  await page.getByRole("link", { name: "Timesheet" }).first().click();
  await expect(page).toHaveURL(/\/timesheet/);
  const cell = page.locator(`tr[data-date="${day.date}"] .sg-timesheet-cell`);
  await expect(cell).toHaveText(/^0\.5\d$/);
  const shownHours = (await cell.textContent())?.trim() ?? "";

  await page.getByRole("button", { name: "Copy hours" }).click();
  const text = await page.evaluate<string>("navigator.clipboard.readText()");
  const period = payPeriodContaining(day.date, me.settings.payPeriod);
  const lines = text.split("\n");
  expect(lines).toHaveLength(diffDays(period.start, period.end) + 1);
  expect(lines[diffDays(period.start, day.date)]).toBe(shownHours);
  // Every other line is blank or decimal hours; nothing like 8:30.
  for (const line of lines) expect(line).toMatch(/^(\d+\.\d{2})?$/);
});
