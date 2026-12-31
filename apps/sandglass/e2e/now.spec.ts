import { readFileSync } from "node:fs";
import type { WorkDayDto } from "../src/shared/api/common";
import type { NowDto } from "../src/shared/api/now";
import { formatClock } from "../src/shared/domain";
import { api, createUser, everyDayFrom, expect, hourNow, TIME_ZONE, test } from "./helpers";

/**
 * Nine hours every day from this hour, so the tests read the same on any
 * weekday and the day's scheduled end is always ahead.
 */
const EVERY_DAY = everyDayFrom(0, 540);

async function today(page: import("@playwright/test").Page): Promise<WorkDayDto> {
  const now = await api<NowDto>(page.request, "GET", "/now");
  const day = now.week.find((d) => d.date === now.today);
  if (!day) throw new Error("today missing");
  return day;
}

test.describe("now", () => {
  test("clock in shows the hours in hand, and Undo takes it back", async ({ page }) => {
    await createUser(page, { settings: EVERY_DAY });
    await page.goto("/now");
    const hero = page.getByRole("region", { name: "Today's hours" });
    await expect(hero).toContainText("all yours");
    await page.getByRole("button", { name: "Clock in" }).click();
    await expect(hero).toContainText("On it since");
    await expect(hero).toHaveAttribute("data-state", "working");
    await expect(page).toHaveTitle(/in hand · Sandglass$/);
    await expect.poll(async () => (await today(page)).segments.length).toBe(1);

    await page.getByRole("button", { name: "Undo" }).last().click();
    await expect(page.getByRole("button", { name: "Clock in" })).toBeVisible();
    await expect.poll(async () => (await today(page)).segments.length).toBe(0);
  });

  test("the Undo toast shows its X under the production CSP, and the X closes it", async ({
    page,
  }) => {
    // Vite doesn't send public/_headers, so apply its connect-src here (plus
    // the dev server's own websocket): it decides which icons can load.
    const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
    const connectSrc = /connect-src [^;]+/.exec(headers)?.[0];
    if (!connectSrc) throw new Error("no connect-src in public/_headers");
    await createUser(page, { settings: EVERY_DAY });
    await page.route("**/now", async (route) => {
      if (route.request().resourceType() !== "document") return route.fallback();
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), "content-security-policy": `${connectSrc} ws:` },
      });
    });
    await page.goto("/now");
    await page.getByRole("button", { name: "Clock in" }).click();

    const toast = page.locator("wa-toast-item").filter({ hasText: "Clocked in at" });
    const close = toast.getByRole("button", { name: "Close" });
    // The path, not the svg: a <wa-icon> that hasn't loaded holds an empty svg.
    await expect(close.locator("wa-icon svg path")).toBeVisible();
    await close.click();
    await expect(toast).toHaveCount(0);
    // Closing keeps the punch; only Undo takes it back.
    await expect.poll(async () => (await today(page)).segments.length).toBe(1);
  });

  test("step out opens the tag sheet after the clock stops; back and done", async ({ page }) => {
    await createUser(page, { settings: EVERY_DAY });
    await page.goto("/now");
    await page.getByRole("button", { name: "Clock in" }).click();
    await expect(page.getByRole("button", { name: "Step out" })).toBeVisible();
    await page.getByRole("button", { name: "Step out" }).click();

    const sheet = page.locator("wa-drawer[open]").filter({ hasText: "Why did you step out?" });
    await expect(sheet.getByRole("radiogroup", { name: "Reason" })).toBeVisible();
    // The clock already stopped behind the sheet.
    await expect(page.getByRole("region", { name: "Today's hours" })).toHaveAttribute(
      "data-state",
      "away",
    );
    await sheet.getByRole("radio", { name: "Errand" }).click();
    await sheet.getByLabel("Why?").fill("post office");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("wa-drawer[open]")).toHaveCount(0);
    await expect
      .poll(async () => (await today(page)).absences[0]?.note ?? null)
      .toBe("post office");

    await page.getByRole("button", { name: "Back to work" }).click();
    await expect(page.getByRole("button", { name: "Done for today" })).toBeVisible();
    await page.getByRole("button", { name: "Done for today" }).click();

    // Leaving with hours still in hand asks once, optionally, why.
    const early = page.locator("wa-drawer[open]").filter({ hasText: "Leaving early?" });
    await expect(early.getByRole("radiogroup", { name: "Reason" })).toBeVisible();
    await early.getByRole("radio", { name: "Appointment" }).click();
    await early.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("wa-drawer[open]")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Today's hours" })).toContainText(
      "Wrapped for today",
    );
    const day = await today(page);
    expect(day.closedAt).not.toBeNull();
    expect(day.shortfallTagId).not.toBeNull();

    // A quiet Back to work after Done.
    await expect(page.getByRole("button", { name: "Back to work" })).toBeVisible();
  });

  test("a deep link in a browser tab asks first, then performs its action once", async ({
    page,
  }) => {
    await createUser(page, { settings: EVERY_DAY });
    await page.goto("/now?do=clock_in");
    await expect(page).toHaveURL(/\/now$/);
    // Any site can link here, so outside the installed app it needs a tap.
    await expect(page.locator("wa-toast-item").getByText("Clock in now?")).toBeVisible();
    expect((await today(page)).segments).toHaveLength(0);
    await page.getByRole("button", { name: "Yes" }).click();
    await expect(page.getByRole("region", { name: "Today's hours" })).toContainText("On it since");
    await expect.poll(async () => (await today(page)).segments.length).toBe(1);
    await page.reload();
    await expect(page.getByRole("button", { name: "Step out" })).toBeVisible();
    expect((await today(page)).segments).toHaveLength(1);
  });

  test("punches made offline sync when the connection is back", async ({ page, context }) => {
    await createUser(page, { settings: EVERY_DAY });
    await page.goto("/now");
    await expect(page.getByRole("button", { name: "Clock in" })).toBeVisible();
    await context.setOffline(true);
    await page.getByRole("button", { name: "Clock in" }).click();
    await expect(page.getByRole("region", { name: "Today's hours" })).toContainText("On it since");
    await expect(page.locator(".sg-now-sync")).toContainText("will sync");
    await context.setOffline(false);
    await expect.poll(async () => (await today(page)).segments.length).toBe(1);
    await expect(page.locator(".sg-now-sync")).toBeHidden();
  });

  test("done with time left after the scheduled end skips the sheet and says what was left", async ({
    page,
  }) => {
    // A one-hour day that started two hours ago has ended; the work day starts at 04:00.
    test.skip((hourNow() - 4 + 24) % 24 < 2, "no ended day this early in the work day");
    await createUser(page, { settings: everyDayFrom(2, 60) });
    await page.goto("/now");
    await page.getByRole("button", { name: "Clock in" }).click();
    await expect.poll(async () => (await today(page)).segments.length).toBe(1);
    await page.getByRole("button", { name: "Done for today" }).click();

    await expect(
      page
        .locator("wa-toast-item")
        .getByText(
          /Done for today at .+ · 1:00 left\. (Better luck tomorrow\.|Some days run short\.|Fresh start tomorrow\.)/,
        ),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Today's hours" })).toContainText(
      "Wrapped for today",
    );
    await expect(page.locator("wa-drawer[open]")).toHaveCount(0);
    await expect.poll(async () => (await today(page)).closedAt).not.toBeNull();
  });

  test("a lunch that started earlier, back earlier, and the schedule edited in place", async ({
    page,
  }) => {
    test.skip((hourNow() - 4 + 24) % 24 < 4, "too early in the work day");
    await createUser(page, { settings: EVERY_DAY });
    const minute = Math.floor(Date.now() / 60_000) * 60_000;
    const ago = (minutes: number) => minute - minutes * 60_000;
    const clock = (at: number) => formatClock(at, TIME_ZONE, "24");
    const spans = async () => {
      const day = await today(page);
      return [day.segments, day.absences].map((rows) => rows.map((r) => [r.start, r.end]));
    };
    await api(page.request, "POST", "/punch", {
      clientId: crypto.randomUUID(),
      action: "clock_in",
      at: ago(180),
      backdated: true,
    });
    await page.goto("/now");
    const hero = page.getByRole("region", { name: "Today's hours" });
    const dialog = (name: string) =>
      page.locator("wa-dialog[open]").filter({ has: page.getByRole("heading", { name }) });

    // Lunch since an hour ago, and still away.
    await page.getByRole("button", { name: /started earlier/ }).click();
    const add = dialog("Add time away");
    await expect(add.getByLabel("From")).toBeFocused();
    await add.getByLabel("From").fill(clock(ago(60)));
    await expect(add.getByTestId("edit-preview")).toContainText(
      `becomes ${clock(ago(180))}–${clock(ago(60))}`,
    );
    await add.getByRole("button", { name: "Save" }).click();
    await expect(add).toHaveCount(0);
    await expect(hero).not.toHaveAttribute("data-state", "working");
    expect(await spans()).toEqual([[[ago(180), ago(60)]], [[ago(60), null]]]);

    // Back half an hour ago: working since then.
    await page.getByRole("button", { name: "Came back earlier" }).click();
    const edit = dialog("Edit time away");
    await expect(edit.getByLabel("Back at")).toBeFocused();
    await edit.getByLabel("Back at").fill(clock(ago(30)));
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit).toHaveCount(0);
    await expect(hero).toHaveAttribute("data-state", "working");
    expect(await spans()).toEqual([
      [
        [ago(180), ago(60)],
        [ago(30), null],
      ],
      [[ago(60), ago(30)]],
    ]);

    // The start of the day, from the list.
    const schedule = page.getByRole("region", { name: "Today's schedule" });
    await schedule.getByRole("button", { name: new RegExp(`Work ${clock(ago(180))}`) }).click();
    const work = dialog("Edit work");
    await work.getByLabel("From").fill(clock(ago(170)));
    await work.getByRole("button", { name: "Save" }).click();
    await expect(work).toHaveCount(0);
    expect((await spans())[0]?.[0]).toEqual([ago(170), ago(60)]);
  });
});
