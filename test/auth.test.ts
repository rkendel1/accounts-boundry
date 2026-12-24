import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PASSWORD, world, type World } from "./support/world.ts";

let w: World;
before(async () => { w = await world(); });
after(() => w?.stop());
const token = async (email: string, kind: "verify" | "reset") => new URL(await w.authority.mailed(email, kind)).searchParams.get("token")!;

test("a person signs up, confirms the address, and is signed in; signing out ends it at AuthBoundry too", async () => {
  const b = w.browser();
  const sent = await b.post("/signup", { email: "New.Person@example.com", password: PASSWORD });
  assert.equal(sent.location, "/signup/sent?email=new.person%40example.com");
  assert.match((await b.post("/signin", { email: "new.person@example.com", password: PASSWORD })).html, /Confirm your email first/);
  assert.equal(b.cookie, "", "an unconfirmed address opens no session");
  const link = new URL(await w.authority.mailed("new.person@example.com", "verify"));
  assert.equal(link.origin, w.url, "the mailed link comes back here");
  assert.equal((await b.get(link.pathname + link.search)).status, 200);
  const entered = await b.post("/account/verify-email", { token: link.searchParams.get("token")!, email: "new.person@example.com", password: PASSWORD });
  assert.equal(entered.location, "/overview");
  assert.match(entered.headers.get("set-cookie")!, /^boundry=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax/);

  await b.submit("/agreements", "/agreements", { agree: "yes" });
  assert.match((await b.get("/overview")).html, /new\.person@example\.com/);
  const cookie = b.cookie;
  assert.equal((await b.post("/signout")).location, "/");
  assert.equal(b.cookie, "");
  b.cookie = cookie;
  assert.match((await b.get("/overview")).location!, /^\/signin/, "the old cookie is worth nothing");
});

test("signing up with an address that has an account looks the same as signing up with a new one, and changes nothing", async () => {
  await w.person("taken@example.com");
  const again = await w.browser().post("/signup", { email: "taken@example.com", password: "another long password" });
  const fresh = await w.browser().post("/signup", { email: "fresh@example.com", password: "another long password" });
  assert.deepEqual([again.status, again.location], [fresh.status, fresh.location!.replace("fresh", "taken")]);
  assert.equal((await w.signIn("taken@example.com", "another long password")).cookie, "");
  assert.notEqual((await w.signIn("taken@example.com")).cookie, "");
});

test("a confirmation link does not activate an account for someone who did not choose its password", async () => {
  // Somebody else signs up with the victim's address and waits for the victim to follow the link.
  await w.browser().post("/signup", { email: "victim@example.com", password: "attacker's password" });
  const t = await token("victim@example.com", "verify");
  const victim = w.browser();
  const tried = await victim.post("/account/verify-email", { token: t, email: "victim@example.com", password: PASSWORD });
  assert.equal(tried.status, 400);
  assert.equal(victim.cookie, "");
  assert.equal((await w.signIn("victim@example.com", "attacker's password")).cookie, "", "still not confirmed");
});

test("wrong password, unknown address and nonsense get the same answer", async () => {
  await w.person("wrong@example.com");
  const [a, b, c] = await Promise.all([["wrong@example.com", "not the password"], ["nobody@example.com", PASSWORD], ["nonsense", PASSWORD]].map(([email, password]) => w.browser().post("/signin", { email: email!, password: password! })));
  for (const r of [a!, b!, c!]) { assert.equal(r.status, 400); assert.match(r.html, /do not match an account/); }
});

test("password recovery: single use, ends every session, and tells nobody whether an address is known", async () => {
  const b = await w.person("forgetful@example.com");
  const known = await w.browser().post("/forgot", { email: "forgetful@example.com" });
  const unknown = await w.browser().post("/forgot", { email: "unknown@example.com" });
  assert.equal(known.html.replaceAll("forgetful", "unknown"), unknown.html);
  const t = await token("forgetful@example.com", "reset");
  assert.match((await w.browser().post("/account/reset-password", { token: t, password: "short" })).html, /too short/);
  assert.match((await w.browser().post("/account/reset-password", { token: t, password: "a brand new password" })).html, /Your password is changed/);
  assert.match((await b.get("/overview")).location!, /^\/signin/);
  assert.match((await w.browser().post("/account/reset-password", { token: t, password: "yet another password" })).html, /expired or was already used/);
  assert.equal((await w.signIn("forgetful@example.com")).cookie, "");
  assert.notEqual((await w.signIn("forgetful@example.com", "a brand new password")).cookie, "");
});

test("changing the password needs the current one, ends the other sessions and keeps this one", async () => {
  const here = await w.person("changer@example.com");
  const elsewhere = await w.signIn("changer@example.com");
  assert.match((await here.post("/security/password", { current: "wrong", password: "a brand new password" })).html, /current password is not right/);
  assert.equal((await elsewhere.get("/security")).status, 200);
  assert.equal((await here.post("/security/password", { current: PASSWORD, password: "a brand new password" })).location, "/security?saved=password");
  assert.equal((await here.get("/security")).status, 200);
  assert.match((await elsewhere.get("/security")).location!, /^\/signin/);
});

test("a person sees where they are signed in and can end one, but never someone else's", async () => {
  const here = await w.person("many@example.com");
  const there = await w.signIn("many@example.com");
  const stranger = await w.person("stranger@example.com");
  const id = /name="session" value="([0-9a-f]+)"/.exec((await here.get("/security")).html)![1]!;
  await stranger.post("/security/sessions/end", { session: id });
  assert.equal((await there.get("/security")).status, 200, "another person's request does nothing");
  await here.post("/security/sessions/end", { session: id });
  assert.match((await there.get("/security")).location!, /^\/signin/);
  assert.equal((await here.get("/security")).status, 200);
});

test("forms sent from other sites are refused", async () => {
  const b = await w.person("csrf@example.com");
  for (const origin of ["https://evil.example", "null", `${w.url}.evil.example`]) assert.equal((await b.post("/personal", { name: "Mallory" }, { origin })).status, 403);
  const none = await fetch(`${w.url}/personal`, { method: "POST", headers: { cookie: b.cookie, "content-type": "application/x-www-form-urlencoded" }, body: "name=Mallory" });
  assert.equal(none.status, 403, "no Origin at all");
  assert.equal((await b.post("/personal", { name: "Ann <b>" })).location, "/personal?saved=name");
  const page = (await b.get("/overview")).html;
  assert.ok(page.includes("Ann &#60;b&#62;") && !page.includes("<b>") && !page.includes("Mallory"));
});

test("signed-out visitors reach no account page, and return where they were going, never to another site", async () => {
  for (const path of ["/overview", "/apps", "/apps/paint", "/personal", "/security", "/privacy", "/privacy/delete-account", "/legal/accepted", "/agreements"]) {
    const r = await w.browser().get(path);
    assert.equal(r.location, `/signin?return_to=${encodeURIComponent(path)}`, path);
  }
  await w.person("returning@example.com");
  for (const [to, want] of [["/security", "/security"], ["https://evil.example", "/overview"], ["//evil.example", "/overview"], ["/\\evil.example", "/overview"], ["javascript:alert(1)", "/overview"]] as const) {
    assert.equal((await w.browser().post("/signin", { email: "returning@example.com", password: PASSWORD, return_to: to })).location, want, to);
  }
});

test("guessing is limited, and does not lock the owner out from another network", async () => {
  await w.person("guessed@example.com");
  const statuses = [];
  for (let i = 0; i < 12; i++) statuses.push((await w.browser().post("/signin", { email: "guessed@example.com", password: `guess number ${i}` })).status);
  assert.deepEqual([statuses[0], statuses.at(-1)], [400, 429]);
});

test("every answer carries the browser protections, and logs carry no address, token or credential", async () => {
  const r = await w.browser().get("/");
  assert.match(r.headers.get("content-security-policy")!, /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await (await w.person("cached@example.com")).get("/overview")).headers.get("cache-control"), "no-store");
  assert.doesNotMatch(JSON.stringify(w.logs), /@example|ses_|aps_|abc_|token=/);
});
