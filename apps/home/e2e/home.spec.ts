import { readFileSync } from "node:fs";
import { compartments, expect, signIn, test, USER } from "./helpers";

const TOOLS = [
  ["Planning Poker", "https://poker.deskdrawer.work/"],
  ["Tidemark", "https://tidemark.deskdrawer.work/"],
  ["Sandglass", "https://sandglass.deskdrawer.work/"],
  ["Sprint Diary", "https://sprintdiary.deskdrawer.work/"],
] as const;

test.describe("home, signed out", () => {
  test("pitches the tools and links each compartment to its tool", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle("Desk Drawer");
    await expect(
      page.getByRole("heading", { level: 1, name: "Small tools for the working day." }),
    ).toBeVisible();
    const links = compartments(page);
    await expect(links).toHaveCount(TOOLS.length);
    for (const [index, [name, href]] of TOOLS.entries()) {
      const link = links.nth(index);
      await expect(link).toHaveAccessibleName(new RegExp(`^${name}\\. `));
      await expect(link).toHaveAttribute("href", href.replace(/\/$/, ""));
    }
    await expect(page.getByText("Room for more")).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "One key" })).toBeVisible();
  });

  test("sign-in goes through /login and comes back to your drawer", async ({ page }) => {
    // With the fake accounts service bound, /login leads to the dev sign-in
    // form; against the real service it is the accounts Worker's /login
    // (test/worker.test.ts checks that redirect).
    await page.goto("/");
    const signInLink = page.getByRole("link", { name: "Sign in", exact: true });
    await expect(signInLink).toHaveAttribute("href", "/login");
    await signInLink.click();
    await expect(page).toHaveURL(/\/api\/auth\/dev-login\?next=%2F$/);
    await page.getByLabel("Email").fill("grace@example.com");
    await page.getByLabel(/^Name/).fill("Grace Hopper");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your drawer" })).toBeVisible();
    await expect(page.getByText("Signed in as grace@example.com")).toBeVisible();
  });

  test("the appearance toggle switches scheme and remembers it", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    const html = page.locator("html");
    await expect(html).toHaveClass(/wa-light/);
    await page.getByRole("radio", { name: "Dark" }).click();
    await expect(html).toHaveClass(/wa-dark/);
    await page.reload();
    await expect(html).toHaveClass(/wa-dark/);
    await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
    await page.getByRole("radio", { name: "System" }).click();
    await expect(html).toHaveClass(/wa-light/);
  });

  test("About, Privacy and the 404 page", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "About" }).click();
    await expect(page).toHaveURL(/\/about$/);
    await expect(page.getByRole("heading", { level: 1, name: "About Desk Drawer" })).toBeVisible();
    await page.getByRole("link", { name: "Privacy" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Privacy" })).toBeVisible();
    await page.getByRole("link", { name: "Terms", exact: true }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await expect(page.getByRole("heading", { level: 1, name: "Terms of service" })).toBeVisible();

    const res = await page.goto("/no-such-drawer");
    expect(res?.status()).toBe(404);
    await expect(
      page.getByRole("heading", { level: 1, name: "Nothing in this compartment" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Back to the drawer" }).click();
    await expect(page).toHaveURL(/\/$/);
  });
});

test.describe("home, signed in", () => {
  test("the account menu ticks the chosen appearance under the production CSP", async ({
    page,
    context,
    baseURL,
  }) => {
    // The dev server leaves the CSP out, so apply public/_headers' connect-src
    // here (plus Vite's own websocket): it decides which icons can load.
    const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
    const connectSrc = /connect-src [^;]+/.exec(headers)?.[0];
    if (!connectSrc) throw new Error("no connect-src in public/_headers");
    await signIn(page, baseURL ?? "");
    // Chromium counts a page fulfilled by a route as non-local, and would
    // block its websocket to the dev server on localhost.
    await context.grantPermissions(["local-network-access"]);
    await page.route(`${baseURL}/`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), "content-security-policy": `${connectSrc} ws:` },
      });
    });
    await page.goto("/");
    await page.getByRole("button", { name: /Account menu/ }).click();
    const chosen = page.getByRole("menuitemcheckbox", { name: "System" });
    await expect(chosen).toBeChecked();
    // The path, not the svg: a <wa-icon> that hasn't loaded holds an empty svg.
    await expect(chosen.locator("wa-icon#check svg path")).toBeVisible();
  });

  test("shows your drawer with the account menu, and signs out", async ({
    page,
    context,
    baseURL,
  }) => {
    await signIn(page, baseURL ?? "");
    await page.goto("/");
    await expect(page).toHaveTitle("Your drawer · Desk Drawer");
    await expect(page.getByRole("heading", { level: 1, name: "Your drawer" })).toBeVisible();
    await expect(page.getByText(`Signed in as ${USER.email}`)).toBeVisible();
    await expect(compartments(page)).toHaveCount(TOOLS.length);
    await expect(page.getByRole("heading", { name: "One key" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Sign in", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: /Account menu/ }).click();
    const account = page.getByRole("menuitem", { name: "Account" });
    await expect(account).toBeVisible();
    await expect(account).toHaveAttribute("href", "http://localhost:5176/account");
    await page.getByRole("menuitemcheckbox", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/wa-dark/);

    await page.getByRole("button", { name: /Account menu/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Small tools for the working day." }),
    ).toBeVisible();
    expect(await context.cookies()).not.toContainEqual(
      expect.objectContaining({ name: "deskdrawer-fake.session_token" }),
    );
  });
});
