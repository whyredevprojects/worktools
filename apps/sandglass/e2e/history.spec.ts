import { addDays } from "@workspace/dates";
import { workDateOf } from "../src/shared/domain";
import { createUser, expect, getDay, TIME_ZONE, test } from "./helpers";

test.describe("history and the day view", () => {
  test("adds a missed day by hand, edits it, and finds it in the month", async ({ page }) => {
    await createUser(page);
    const today = workDateOf(Date.now(), TIME_ZONE);
    let date = addDays(today, -2);
    while (![1, 2, 3, 4].includes(new Date(`${date}T12:00:00Z`).getUTCDay())) {
      date = addDays(date, -1);
    }

    await page.goto(`/history?month=${date.slice(0, 7)}`);
    await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
    await page.locator(`.sg-timesheet-calendar a[href="/history/${date}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/history/${date}$`));

    await page.getByRole("button", { name: "Add work" }).click();
    const add = page
      .locator("wa-dialog[open]")
      .filter({ has: page.getByRole("heading", { name: "Add work" }) });
    await add.getByLabel("From").fill("09:00");
    await add.getByLabel("Until").fill("17:45");
    await add.getByRole("button", { name: "Save" }).click();
    // Not toBeHidden: a wa-dialog has no box of its own, so that passes while it is still open.
    await expect(add).toHaveCount(0);
    await expect(page.getByText("added by hand")).toBeVisible();

    // Time away inside the work splits it, and the dialog says so first.
    await page.getByRole("button", { name: "Add time away" }).click();
    const away = page
      .locator("wa-dialog[open]")
      .filter({ has: page.getByRole("heading", { name: "Add time away" }) });
    await away.getByLabel("From").fill("15:00");
    await away.getByLabel("Until").fill("15:55");
    await expect(away.getByTestId("edit-preview")).toHaveText(
      "Work 09:00–17:45 becomes 09:00–15:00 and 15:55–17:45",
    );
    await away.getByRole("button", { name: "Save" }).click();
    await expect(away).toHaveCount(0);
    await expect(page.getByRole("button", { name: /09:00 – 15:00/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /15:55 – 17:45/ })).toBeVisible();

    // Deleting it joins the work up again.
    await page.getByRole("button", { name: /15:00 – 15:55/ }).click();
    const editAway = page
      .locator("wa-dialog[open]")
      .filter({ has: page.getByRole("heading", { name: "Edit time away" }) });
    await expect(editAway.getByText("its time counts as work")).toBeVisible();
    await editAway.getByRole("button", { name: "Delete" }).click();
    await expect(editAway).toHaveCount(0);

    // Edit it: the hand-entered row stays marked.
    await page.getByRole("button", { name: /09:00 – 17:45/ }).click();
    const edit = page
      .locator("wa-dialog[open]")
      .filter({ has: page.getByRole("heading", { name: "Edit work" }) });
    await edit.getByLabel("Until").fill("18:00");
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit).toHaveCount(0);
    const day = await getDay(page.request, date);
    expect(day.manual).toBe(true);
    expect(day.totals.workedMs).toBe(9 * 3_600_000);

    await page.goto(`/history?month=${date.slice(0, 7)}`);
    await page.getByRole("radio", { name: "Edited" }).click();
    await expect(page.locator(".sg-timesheet-list-item")).toHaveCount(1);
    await expect(page.locator(".sg-timesheet-list-item")).toContainText("9.00");
  });
});
