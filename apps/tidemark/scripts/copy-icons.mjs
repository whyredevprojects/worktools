// Copies the Font Awesome Free SVGs Tidemark uses into public/icons/fa so
// <wa-icon> loads them from our own origin (CSP: connect-src 'self').
// Run after adding an icon: `node scripts/copy-icons.mjs`.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules/@fortawesome/fontawesome-free/svgs");
const dest = join(root, "public/icons/fa");

const ICONS = {
  regular: [
    "sun",
    "moon",
    "calendar",
    "house",
    "bell",
    "bell-slash",
    "envelope",
    "eye",
    "trash-can",
    "life-ring",
    "pen-to-square",
    // Inside Web Awesome's own components (see src/client/wa-setup.ts).
    "circle-xmark",
    "eye-slash",
  ],
  solid: [
    "calendar-week",
    "book-open",
    "chart-line",
    "gear",
    "feather",
    "xmark",
    "arrow-left",
    "arrow-right",
    "check",
    "cloud-arrow-up",
    "magnifying-glass",
    "pen",
    "rotate-right",
    "water",
    "chevron-left",
    "chevron-right",
    "key",
    "download",
    "circle-info",
    "forward",
    // Inside Web Awesome's own components, with check, xmark and the chevrons above.
    "chevron-down",
    "minus",
  ],
};

for (const [variant, names] of Object.entries(ICONS)) {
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
