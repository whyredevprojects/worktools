import { registerIconLibrary } from "@awesome.me/webawesome/dist/components/icon/library.js";
import { setIconPath } from "@awesome.me/webawesome/dist/utilities/base-path.js";

// Icons are self-hosted (public/icons/fa, see scripts/copy-icons.mjs) so the
// CSP can stay connect-src 'self'. Must run before any component loads.
setIconPath("/icons/fa");

// Web Awesome's own "system" icons (the X on toasts and sheets, a select's
// chevron, a checkbox's tick) are data: URIs it fetches, which connect-src
// 'self' refuses. Serve them from the same folder; scripts/icons/system.json
// lists the ones our components use.
registerIconLibrary("system", {
  resolver: (name: string, _family?: string, variant = "solid") =>
    `/icons/fa/${variant === "regular" ? "regular" : "solid"}/${name}.svg`,
  mutator: (svg: SVGElement) => {
    if (!svg.hasAttribute("fill")) svg.setAttribute("fill", "currentColor");
  },
});
