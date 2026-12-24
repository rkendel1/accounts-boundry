import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadLegal } from "../src/legal.ts";
import { loadRegistry } from "../src/registry.ts";
import { world, type World } from "./support/world.ts";

let w: World;
before(async () => { w = await world({ legal: false }); });
after(() => w?.stop());

test("sign-up stays closed until there are Boundry-wide terms and a privacy policy to read", async () => {
  assert.match((await w.browser().get("/signup")).html, /Accounts are not open yet/);
  mkdirSync(join(w.legalDir, "later-terms"));
  writeFileSync(join(w.legalDir, "later-terms", "document.json"), JSON.stringify({ title: "Later Terms", kind: "terms", applies_to: "all", acceptance: "required" }));
  await w.restart();
  assert.match((await w.browser().get("/legal/later-terms")).html, /not published yet/, "its address exists before its text does");
  const mails = w.authority.mailCount();
  assert.match((await w.browser().post("/signup", { email: "early@example.com", password: "correct horse battery" })).html, /not open yet/);
  assert.equal(w.authority.mailCount(), mails, "nothing reached AuthBoundry");
  w.publish("test-terms", "2026-01-01", "Test Terms", "all", "First terms.");
  w.publish("test-privacy", "2026-01-01", "Test Privacy", "all", "First privacy.");
  await w.restart();
  assert.match((await w.browser().get("/signup")).html, /Create your Boundry account/);
});

test("a changed document is asked for again, and both versions stay readable", async () => {
  const b = await w.signUp("reader@example.com");
  assert.match((await b.get("/overview")).location!, /^\/agreements/);
  assert.match((await b.submit("/agreements", "/agreements")).html, /Tick the box/);
  await b.submit("/agreements", "/agreements", { agree: "yes" });

  w.publish("test-terms", "2026-02-01", "Test Terms", "all", "Clearer wording.", false);
  await w.restart();
  assert.equal((await b.get("/overview")).status, 200, "a minor change asks nothing");
  w.publish("test-terms", "2026-03-01", "Test Terms", "all", "Second terms.");
  w.publish("test-terms", "2099-01-01", "Test Terms", "all", "Future terms.");
  await w.restart();
  assert.match((await b.get("/overview")).location!, /^\/agreements/);
  assert.match((await b.get("/agreements")).html, /Changed since you accepted it: Second terms\./);
  assert.equal((await b.get("/privacy")).status, 200, "leaving never needs an agreement first");

  // Agreeing to what an old page showed is not agreeing to what is in force.
  const old = w.portal.legal.get("test-terms")!.versions.find((v) => v.version === "2026-01-01")!;
  assert.match((await b.post("/agreements", { agree: "yes", shown: `test-terms@2026-01-01@${old.digest}` })).html, /changed while you were reading/);
  await b.submit("/agreements", "/agreements", { agree: "yes" });
  const mine = (await b.get("/legal/accepted")).html;
  assert.match(mine, /Version 2026-03-01, accepted/);
  assert.match(mine, /Version 2026-01-01, accepted[^]*since replaced/);

  const visitor = w.browser();
  assert.match((await visitor.get("/legal/test-terms")).html, /Second terms\./);
  assert.match((await visitor.get("/legal/test-terms/2026-01-01")).html, /Replaced by a later version[^]*First terms\./);
  assert.match((await visitor.get("/legal/test-terms/2099-01-01")).html, /Not in force yet/);
  assert.equal((await visitor.get("/legal/test-terms/1999-01-01")).status, 404);
});

test("a published version that is edited or removed stops the server from starting", () => {
  const file = join(w.legalDir, "test-terms", "2026-01-01.md");
  const text = readFileSync(file, "utf8");
  for (const [from, to] of [["---\nFirst terms.", "---\nOther terms."], ["effective: 2026-01-01", "effective: 2025-01-01"], ["material: true", "material: false"], ["status: published", "status: draft"]] as const) {
    assert.ok(text.includes(from));
    writeFileSync(file, text.replace(from, to));
    assert.throws(() => loadLegal(w.legalDir, {}), /was changed after it was published|is now missing/, to);
  }
  writeFileSync(file, text);
  loadLegal(w.legalDir, {});
});

test("what this repository publishes: two applications, their policies, and no Boundry-wide text yet", () => {
  const dir = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url));
  const registry = loadRegistry(dir("registry"), false);
  const legal = loadLegal(dir("legal"), { applications: registry.all().map((a) => a.id) });
  assert.ok(registry.get("color-anything") && registry.get("become"));
  assert.deepEqual(legal.supplements("become").map((d) => d.id).sort(), ["become-privacy", "become-terms"]);
  for (const d of legal.documents) if (!d.versions.length) assert.equal(legal.current(d), undefined);
});
