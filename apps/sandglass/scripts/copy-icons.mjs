// Copies the Font Awesome Free SVGs Sandglass uses into public/icons/fa so
// <wa-icon> loads them from our own origin (CSP: connect-src 'self').
//
// The icon lists live in scripts/icons/*.json, one file per owner (shell =
// foundation, system = the icons inside Web Awesome's own components, plus
// now, timesheet, stats, settings), so feature slices add icons without
// editing a shared list. Run after adding one:
//   pnpm run icons
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules/@fortawesome/fontawesome-free/svgs");
const dest = join(root, "public/icons/fa");
const lists = join(root, "scripts/icons");

/** @type {Record<string, Set<string>>} */
const icons = { regular: new Set(), solid: new Set() };
for (const file of readdirSync(lists).filter((f) => f.endsWith(".json"))) {
  const list = JSON.parse(readFileSync(join(lists, file), "utf8"));
  for (const variant of Object.keys(icons)) {
    for (const name of list[variant] ?? []) icons[variant].add(name);
  }
}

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
