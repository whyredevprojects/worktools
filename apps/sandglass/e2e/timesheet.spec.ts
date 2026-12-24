import { addDays, diffDays, zonedTimeToUtc } from "@workspace/dates";
import { DEFAULT_PAY_PERIOD, payPeriodContaining, workDateOf } from "../src/shared/domain";
import { api, createUser, expect, getDay, TIME_ZONE, test } from "./helpers";

/** A weekday (Mon–Thu) a week or more ago, so it has rolled over and is never "today". */
function pastWeekday(): string {
  let d = addDays(workDateOf(Date.now(), TIME_ZONE), -7);
  while (![1, 2, 3, 4].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) d = addDays(d, -1);
  return d;
}

const at = (date: string, time: string) => zonedTimeToUtc(date, time, TIME_ZONE);

test.describe("timesheet", () => {
  test("shows the period's decimal hours, copies them one per line, and blanks leave", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await createUser(page);
    const worked = pastWeekday();
    const leave = addDays(worked, -1);
    await api(page.request, "POST", `/days/${worked}/segments`, {
      start: at(worked, "09:00"),
      end: at(worked, "17:30"),
    });
    await api(page.request, "PUT", `/days/${leave}/override`, { type: "pto" });
    const period = payPeriodContaining(worked, DEFAULT_PAY_PERIOD);

    await page.goto(`/timesheet/${period.start}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const row = page.locator(`tr[data-date="${worked}"]`);
    await expect(row.locator(".sg-timesheet-cell")).toHaveText("8.50");
    if (leave >= period.start) {
      await expect(page.locator(`tr[data-date="${leave}"]`)).toContainText("PTO");
    }

    await page.getByRole("button", { name: "Copy hours" }).click();
    const text = await page.evaluate<string>("navigator.clipboard.readText()");
    const lines = text.split("\n");
    expect(lines).toHaveLength(diffDays(period.start, period.end) + 1);
    expect(lines[diffDays(period.start, worked)]).toBe("8.50");
    if (leave >= period.start) expect(lines[diffDays(period.start, leave)]).toBe("");

    // The format is remembered: H:MM.
    await page.getByText("Format and rounding").click();
    await page.getByRole("radio", { name: "8:45" }).click();
    await expect(row.locator(".sg-timesheet-cell")).toHaveText("8:30");
    await page.reload();
    await expect(page.locator(`tr[data-date="${worked}"] .sg-timesheet-cell`)).toHaveText("8:30");
  });

  test("a submitted period warns before a day in it changes", async ({ page }) => {
    await createUser(page);
    const worked = pastWeekday();
    await api(page.request, "POST", `/days/${worked}/segments`, {
      start: at(worked, "09:00"),
      end: at(worked, "17:00"),
    });
    const period = payPeriodContaining(worked, DEFAULT_PAY_PERIOD);
    await page.goto(`/timesheet/${period.start}`);
    await page.getByRole("button", { name: "Mark as submitted" }).click();
    await expect(page.getByTestId("submitted-stamp")).toBeVisible();

    await page.goto(`/history/${worked}`);
    await page.getByRole("button", { name: "Set day type" }).click();
    const dayType = page
      .locator("wa-dialog[open]")
      .filter({ has: page.getByRole("heading", { name: "Set day type" }) });
    await dayType.getByRole("radio", { name: "Sick" }).click();
    await dayType.getByRole("button", { name: "Save" }).click();
    await expect(dayType.getByText("marked as submitted")).toBeVisible();
    await dayType.getByRole("button", { name: "Change it anyway" }).click();
    await expect(dayType).toBeHidden();
    await expect(page.getByText("Credits 9:00 for the balance")).toBeVisible();
  });

  test("edits times straight from the table, typed the short way", async ({ page }) => {
    await createUser(page);
    const worked = pastWeekday();
    let empty = addDays(worked, -1);
    while (![1, 2, 3, 4].includes(new Date(`${empty}T12:00:00Z`).getUTCDay())) {
      empty = addDays(empty, -1);
    }
    await api(page.request, "POST", `/days/${worked}/segments`, {
      start: at(worked, "09:00"),
      end: at(worked, "17:00"),
    });
    const period = payPeriodContaining(worked, DEFAULT_PAY_PERIOD);
    await page.goto(`/timesheet/${period.start}`);
    const row = page.locator(`tr[data-date="${worked}"]`);
    await expect(row.locator(".sg-timesheet-cell")).toHaveText("8.00");

    // Out opens the stretch with the cursor in Until and the time selected:
    // typing replaces it, Enter saves.
    await row.getByRole("button", { name: /clock-out/ }).click();
    const edit = page
      .locator("wa-dialog[open]")
      .filter({ has: page.getByRole("heading", { name: "Edit work" }) });
    await expect(edit.getByLabel("Until")).toBeFocused();
    await page.keyboard.type("1745");
    await expect(edit.getByText("Reads as 17:45")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(edit).toBeHidden();
    await expect(row.locator(".sg-timesheet-cell")).toHaveText("8.75");

    // In, then ↑ twice: 09:00 → 09:10.
    await row.getByRole("button", { name: /clock-in/ }).click();
    await expect(edit.getByLabel("From")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(edit.getByLabel("From")).toHaveValue("09:10");
    await page.keyboard.press("Enter");
    await expect(edit).toBeHidden();
    await expect(row.locator(".sg-timesheet-cell")).toHaveText("8.58");
    await expect
      .poll(async () => (await getDay(page.request, worked)).totals.workedMs)
      .toBe((8 * 60 + 35) * 60_000);

    // A day with nothing punched offers Add.
    if (empty >= period.start) {
      const emptyRow = page.locator(`tr[data-date="${empty}"]`);
      await emptyRow.getByRole("button", { name: /Add work on/ }).click();
      const add = page
        .locator("wa-dialog[open]")
        .filter({ has: page.getByRole("heading", { name: "Add work" }) });
      await expect(add.getByLabel("From")).toBeFocused();
      await page.keyboard.type("830");
      await page.keyboard.press("Tab");
      await page.keyboard.type("16.15");
      await page.keyboard.press("Enter");
      await expect(add).toBeHidden();
      await expect(emptyRow.locator(".sg-timesheet-cell")).toHaveText("7.75");
    }

    // A click selects the whole time too; −5/+5 step it.
    await row.getByRole("button", { name: /clock-out/ }).click();
    await edit.getByLabel("From").click();
    await page.keyboard.type("10");
    await expect(edit.getByLabel("From")).toHaveValue("10");
    await edit.getByRole("button", { name: "5 minutes later" }).first().click();
    await expect(edit.getByLabel("From")).toHaveValue("10:05");

    // Text that isn't a time is refused, not saved as the old value.
    await edit.getByLabel("Until").click();
    await page.keyboard.type("half five");
    await expect(edit.getByText("Type a time like 9:30 or 1745.")).toBeVisible();
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit.getByText("The end isn't a time")).toBeVisible();
  });

  test("finishes a lunch never clocked back in from, then changes it", async ({ page }) => {
    await createUser(page);
    const worked = pastWeekday();
    for (const [action, time] of [
      ["clock_in", "09:00"],
      ["lunch", "15:30"],
    ] as const) {
      await api(page.request, "POST", "/punch", {
        clientId: crypto.randomUUID(),
        action,
        at: at(worked, time),
      });
    }
    const period = payPeriodContaining(worked, DEFAULT_PAY_PERIOD);
    const dialog = (name: string) =>
      page.locator("wa-dialog[open]").filter({ has: page.getByRole("heading", { name }) });
    const away = dialog("Edit time away");

    // From the work itself, the dialog says what is in the way and leads there.
    await page.goto(`/history/${worked}`);
    await page.getByRole("button", { name: /09:00 – 15:30/ }).click();
    const work = dialog("Edit work");
    await work.getByRole("button", { name: "Finish the break" }).click();
    await expect(work).toBeHidden();
    await expect(away.getByLabel("Back at")).toBeVisible();
    await away.getByRole("button", { name: "Cancel" }).click();
    await expect(away).toBeHidden();

    // Out opens the break the day stopped at.
    await page.goto(`/timesheet/${period.start}`);
    const row = page.locator(`tr[data-date="${worked}"]`);
    await expect(row.getByRole("button", { name: /break, no end/ })).toBeVisible();
    await row.getByRole("button", { name: /clock-out/ }).click();
    await expect(away.getByLabel("Back at")).toBeFocused();
    await page.keyboard.type("1600");
    await away.getByLabel("Then worked until").fill("1800");
    await away.getByRole("button", { name: "Save" }).click();
    await expect(away).toBeHidden();
    await expect(row.getByRole("button", { name: /clock-out, 18:00/ })).toBeVisible();
    await expect(row.locator(".sg-timesheet-cell")).toHaveText("9.00");

    // Break opens it again; the work around it follows.
    await row.getByRole("button", { name: /break, paid/ }).click();
    await away.getByLabel("Until").fill("16:30");
    await away.getByRole("button", { name: "Save" }).click();
    await expect(away).toBeHidden();
    await expect(row.locator(".sg-timesheet-cell")).toHaveText("8.50");
    const day = await getDay(page.request, worked);
    expect(day.segments.map((x) => [x.start, x.end])).toEqual([
      [at(worked, "09:00"), at(worked, "15:30")],
      [at(worked, "16:30"), at(worked, "18:00")],
    ]);
  });
});
