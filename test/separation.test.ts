/**
 * Consumers and AppBoundry's business users never mix. They live in two AuthBoundry deployments (docs/DEPLOYMENT.md), so an
 * account, a password or a session of one is unknown to the other, whatever address was used.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Authority } from "../src/authority.ts";
import { startAuthority, type TestAuthority } from "./support/authority.ts";
import { PASSWORD, world, type World } from "./support/world.ts";

let w: World;
let business: TestAuthority;
let staff: Authority;
before(async () => {
  [w, business] = await Promise.all([world(), startAuthority("https://business.example", "default")]);
  staff = new Authority({ url: business.url, tenant: "default", application: "accounts", returnPath: "/overview" });
});
after(() => Promise.all([w?.stop(), business?.stop()]));

test("a business account is not a Boundry account, even for the same person and address", async () => {
  await staff.signUp("both@example.com", "the business password");
  assert.ok(await staff.verifyEmail(new URL(await business.mailed("both@example.com", "verify")).searchParams.get("token")!));
  const atWork = await staff.signIn("both@example.com", "the business password");
  assert.ok("credential" in atWork);

  assert.equal((await w.signIn("both@example.com", "the business password")).cookie, "", "the business password opens nothing here");
  assert.deepEqual(await w.portal.startSession(atWork.credential, undefined), { refused: "not_yours" }, "nor does a business session");

  const b = await w.person("both@example.com");
  const [mine] = await w.portal.store.all("account", { email: "both@example.com" });
  assert.notEqual(mine!.id, (await staff.session(atWork.credential))!.principal, "two identities");
  assert.ok("refused" in (await staff.signIn("both@example.com", PASSWORD)), "and the consumer password opens nothing there");

  // Deleting the consumer account does not touch the business one.
  await b.post("/privacy/delete-account", { password: PASSWORD, confirm: "yes" });
  assert.equal((await w.signIn("both@example.com")).cookie, "");
  assert.ok("credential" in (await staff.signIn("both@example.com", "the business password")));
});

test("the consumer authority signs nobody in to AppBoundry", async () => {
  await w.person("consumer@example.com");
  const answer = await fetch(`${w.authority.url}/_authboundry/browser/credentials`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ application: "appboundry", connector: "local", tenant: "consumers", username: "consumer@example.com", password: PASSWORD, return_to: "/application" }) });
  assert.ok(answer.status >= 400);
  assert.ok(!(await answer.text()).includes("credential\":\""));
});

test("the pages speak to people, not to developers", async () => {
  const b = await w.person("plain@example.com");
  for (const path of ["/overview", "/apps", "/personal", "/security", "/privacy"]) {
    const text = (await b.get(path)).html.replace(/<[^>]+>/g, " ");
    assert.doesNotMatch(text, /\b(API|tenant|principal|organization|control plane|webhook|namespace|FeltDB|AuthBoundry)\b/i, path);
  }
});
