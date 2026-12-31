// Copies the Font Awesome Free SVGs the home app uses into public/icons/fa so
// <wa-icon> loads them from our own origin (CSP: connect-src 'self').
// Keep this list to exactly the icons the pages use (design.md §4.6); the
// sign-in and account icons in that list belong to the accounts app now.
// Run after changing it:
//   pnpm run icons
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const icons = {
  regular: ["user"],
  solid: [
    "arrow-left",
    "arrow-right",
    "box",
    "check", // the account menu's tick, drawn by Web Awesome (src/client/wa-setup.ts)
    "chevron-down",
    "circle-half-stroke",
    "key",
    "moon",
    "right-from-bracket",
    "sun",
  ],
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules/@fortawesome/fontawesome-free/svgs");
const dest = join(root, "public/icons/fa");

rmSync(dest, { recursive: true, force: true });
for (const [variant, names] of Object.entries(icons)) {
  mkdirSync(join(dest, variant), { recursive: true });
  for (const name of names) {
    // <wa-icon> supplies the accessible name; the SVG itself is decorative.
    const svg = readFileSync(join(src, variant, `${name}.svg`), "utf8").replace(
      "<svg ",
      '<svg aria-hidden="true" ',
    );
    writeFileSync(join(dest, variant, `${name}.svg`), svg);
  }
}
console.log("Copied icons to public/icons/fa");
