import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PASSWORD, until, world, type World } from "./support/world.ts";

let w: World;
before(async () => { w = await world(); await w.registerApps(); });
after(() => w?.stop());

/** Make every waiting step due, as if its retry time had come, and run the worker. */
async function later() {
  for (const r of await w.portal.store.all("request")) if (!r.finished_at) await w.portal.store.put("request", { ...r, steps: r.steps.map((s) => ({ ...s, next_at: 0 })) });
  await w.portal.lifecycle.tick();
}
const remove = (b: Awaited<ReturnType<World["person"]>>) => b.submit("/privacy/delete-account", "/privacy/delete-account", { password: PASSWORD, confirm: "yes" });

test("removing one application deletes its data only, and leaves the account and the other application alone", async () => {
  const b = await w.person("one@example.com");
  const [paint, notes] = [await w.connect(b, w.paint), await w.connect(b, w.notes)];
  const id = paint.identity.principal_id;
  w.paint.data.set(id, ["picture"]);
  w.notes.data.set(id, ["note"]);
  await b.submit("/apps/paint/remove", "/apps/paint/remove");
  await until("Paint is told", () => !w.paint.data.has(id));
  assert.deepEqual(w.notes.data.get(id), ["note"]);
  const [event] = w.paint.received.slice(-1);
  assert.deepEqual([event.type, event.application, event.principal_id, event.scope], ["account.deletion.requested", "paint", id, "application"]);
  assert.ok(!JSON.stringify(event).includes("one@example.com"), "the application is told who by id, not by address");
  assert.equal((await w.appCall(w.paint, "session", {}, paint.session)).status, 401);
  assert.equal((await w.appCall(w.notes, "session", {}, notes.session)).status, 200);
  await until("the connection is gone", async () => !(await w.portal.connection(id, "paint")));
  assert.match((await b.get("/apps/paint")).html, /You last removed it/);
  // Coming back is a new connection: it asks again.
  assert.match((await b.get(w.startSignIn(w.paint).path)).location!, /^\/connect/);
});

test("a removal is not called done until the application says it is, across failures and a restart", async () => {
  const b = await w.person("slow@example.com");
  const { identity: { principal_id: id }, session } = await w.connect(b, w.paint);
  w.paint.data.set(id, ["picture"]);
  const normal = w.paint.answer;
  const answers = [
    () => ({ status: 500, body: {} }),
    () => ({ status: 200, body: { ok: true } }),
    () => ({ status: 200, body: { request_id: "req_of-somebody-else", status: "completed" } }),
    (e: any) => ({ status: 202, body: { request_id: e.request_id, status: "processing" } }),
  ];
  let n = 0;
  w.paint.answer = (e) => answers[Math.min(n++, 3)]!(e);
  const before = w.paint.received.length;
  await b.post("/apps/paint/remove");
  await until("first delivery", () => w.paint.received.length > before);
  assert.equal((await w.appCall(w.paint, "session", {}, session)).status, 401, "access ends at once");
  await later();
  await later();
  let page = (await b.get("/apps/paint")).html;
  assert.match(page, /has not confirmed yet/);
  assert.doesNotMatch(page, /Done /);
  await w.restart();
  await later();
  page = (await b.get("/apps/paint")).html;
  assert.match(page, /Paint is working on it/);
  assert.equal((await b.get(w.startSignIn(w.paint).path)).status, 409, "no reconnecting while data is being removed");
  assert.ok(w.paint.data.has(id));
  w.paint.answer = normal;
  await later();
  assert.ok(!w.paint.data.has(id));
  assert.match((await b.get("/apps/paint")).html, /You last removed it/);
  assert.equal(new Set(w.paint.received.slice(before).map((e) => e.request_id)).size, 1, "every delivery is the same request");
});

test("deleting the whole account: identity, every application, this portal, and nothing left on disk", async () => {
  const b = await w.person("gone.forever@example.com");
  await b.post("/personal", { name: "Gwendolyn Gone" });
  const paint = await w.connect(b, w.paint, ["name"]);
  await w.connect(b, w.notes);
  const id = paint.identity.principal_id;
  w.paint.data.set(id, ["picture"]);
  w.notes.data.set(id, ["note"]);
  const other = await w.person("stays@example.com");
  const normal = w.notes.answer;
  w.notes.answer = () => ({ status: 503, body: {} });

  assert.match((await b.submit("/privacy/delete-account", "/privacy/delete-account", { password: "not my password", confirm: "yes" })).html, /not your password/);
  assert.match((await b.submit("/privacy/delete-account", "/privacy/delete-account", { password: PASSWORD })).html, /Tick the box/);
  assert.equal((await b.get("/overview")).status, 200, "nothing happened yet");

  const receipt = (await remove(b)).location!;
  assert.match(receipt, /^\/deletions\/[A-Za-z0-9_-]{43}$/);
  assert.equal(b.cookie, "");
  let page = (await w.browser().get(receipt)).html;
  assert.match(page, /is being deleted/);
  assert.match(page, /Notes has not confirmed yet/);
  assert.doesNotMatch(page, /Your account is deleted/);
  assert.equal((await w.signIn("gone.forever@example.com")).cookie, "");
  assert.equal((await w.appCall(w.paint, "session", {}, paint.session)).status, 401);
  assert.ok(!w.paint.data.has(id) && w.notes.data.has(id));

  // The address cannot start over while an application still holds the old data.
  const early = w.browser();
  await early.post("/signup", { email: "gone.forever@example.com", password: PASSWORD });
  const token = new URL(await w.authority.mailed("gone.forever@example.com", "verify")).searchParams.get("token")!;
  assert.equal((await early.post("/account/verify-email", { token, email: "gone.forever@example.com", password: PASSWORD })).status, 409);

  await w.restart();
  w.notes.answer = (e) => { w.notes.data.delete(e.principal_id); return { status: 200, body: { request_id: e.request_id, status: "completed", retained: [{ category: "Invoices", reason: "Tax law, 7 years" }] } }; };
  await later();
  w.notes.answer = normal;
  page = (await w.browser().get(receipt)).html;
  assert.match(page, /Your account is deleted/);
  assert.match(page, /Kept: Invoices — Tax law, 7 years/);
  assert.match(page, /Kept: Record of accepted terms/);
  const disk = w.disk();
  for (const trace of ["gone.forever", "Gwendolyn", id]) assert.ok(!disk.includes(trace), `${trace} is still on disk`);
  assert.ok(disk.includes("stays@example.com"), "(and the check can see what is there)");
  assert.equal((await other.get("/overview")).status, 200);

  // Now it can start over, with nothing from before.
  const back = await w.signIn("gone.forever@example.com");
  assert.match((await back.get("/overview")).location!, /^\/agreements/, "asked for the terms again");
  await back.submit("/agreements", "/agreements", { agree: "yes" });
  assert.match((await back.get("/apps")).html, /None yet/);
  assert.doesNotMatch((await back.get("/personal")).html, /Gwendolyn/);
});

test("if AuthBoundry cannot be reached, a deletion waits and finishes later; if it refuses, the account is as it was", async () => {
  const b = await w.person("outage@example.com");
  const real = w.portal.authority.deleteAccount;
  const { AuthorityUnavailable } = await import("../src/authority.ts");
  w.portal.authority.deleteAccount = async () => { throw new AuthorityUnavailable("down"); };
  const receipt = (await remove(b)).location!;
  assert.match((await w.browser().get(receipt)).html, /has not answered yet/);
  w.portal.authority.deleteAccount = real;
  await later();
  assert.match((await w.browser().get(receipt)).html, /Your account is deleted/);

  const c = await w.person("owner@example.com");
  w.portal.authority.deleteAccount = async () => ({ result: "refused", reason: "owns_organizations" });
  assert.equal((await remove(c)).location, "/privacy");
  w.portal.authority.deleteAccount = real;
  assert.match((await c.get("/privacy")).html, /Your account was not deleted.*owns organizations/s);
  assert.equal((await c.get("/overview")).status, 200);
});

test("without deletion at AuthBoundry, none is offered", async () => {
  const b = await w.person("older@example.com");
  await w.restart();
  w.portal.authority.supportsDeletion = async () => false;
  assert.match((await b.get("/privacy")).html, /not available at the moment/);
  assert.equal((await b.get("/privacy/delete-account")).location, "/privacy");
  assert.equal((await b.post("/privacy/delete-account", { password: PASSWORD, confirm: "yes" })).location, "/privacy");
  assert.equal((await b.get("/overview")).status, 200);
  await w.restart();
});

test("an export holds what this portal and each application hand over, for its owner only", async () => {
  const [b, stranger] = [await w.person("export@example.com"), await w.person("nosy@example.com")];
  const { identity: { principal_id: id } } = await w.connect(b, w.paint);
  w.paint.data.set(id, ["picture"]);
  await b.post("/privacy/export");
  const path = /\/privacy\/export\/req_[A-Za-z0-9_-]+/.exec((await b.get("/privacy")).html)![0];
  const file = await b.get(path);
  const data = JSON.parse(file.html);
  assert.equal(data.accounts.account.email, "export@example.com");
  assert.deepEqual(data.paint, { items: ["picture"] });
  assert.deepEqual(data.accounts.legal_acceptances.map((a: any) => a.document).sort(), ["paint-terms", "test-privacy", "test-terms"]);
  assert.doesNotMatch(file.html, /credential|ses_/);
  assert.equal((await stranger.get(path)).status, 404);
  assert.ok(!w.disk().includes("picture"), "sealed on disk");
});

test("what is on disk holds no usable credential", async () => {
  const b = await w.person("disk@example.com");
  const { session } = await w.connect(b, w.paint);
  const disk = w.disk();
  for (const secret of [b.cookie.split("=")[1]!, session, session.split(".")[1]!]) assert.ok(!disk.includes(secret));
});
