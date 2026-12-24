/** Render the site's pages and run the design foundation's own conformance check on them (@stack-ui/core). */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { world } from "../test/support/world.ts";

const out = mkdtempSync(join(tmpdir(), "accounts-pages-"));
const w = await world();
let status = 1;
try {
  await w.registerApps();
  const person = await w.person("pages@example.com");
  await w.connect(person, w.paint);
  for (const [browser, paths] of [[w.browser(), ["/", "/signin", "/signup", "/forgot", "/legal", "/legal/test-terms", "/support"]], [person, ["/overview", "/apps", "/apps/paint", "/apps/island", "/personal", "/security", "/privacy", "/privacy/delete-account", "/legal/accepted"]]] as const)
    for (const path of paths) { const page = await browser.get(path); if (page.status !== 200) throw new Error(`${path}: ${page.status}`); writeFileSync(join(out, `${path.slice(1).replaceAll("/", "-") || "home"}.html`), page.html); }
  const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
  status = spawnSync(process.execPath, [root("node_modules/@stack-ui/core/bin/conformance.mjs"), "--independent", "accounts", "--app", "--html", out, "--css", root("public/app.css"), "--source", root("src"), root("public/theme.js"), "--exceptions", root("stack-exceptions.json")], { stdio: "inherit" }).status ?? 1;
} finally { await w.stop(); rmSync(out, { recursive: true, force: true }); }
process.exit(status);
