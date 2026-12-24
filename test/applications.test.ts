import assert from "node:assert/strict";
import { writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { register } from "../src/cli.ts";
import { world, type World } from "./support/world.ts";

let w: World;
let operator: Awaited<ReturnType<World["registerApps"]>>;
before(async () => { w = await world(); operator = await w.registerApps(); });
after(() => w?.stop());

test("an application gets only what the person agreed to", async () => {
  const b = await w.person("min@example.com");
  await b.post("/personal", { name: "Min" });
  const { path } = w.startSignIn(w.paint);
  const asked = await b.get((await b.get(path)).location!);
  assert.match(asked.html, /Continue to Paint\?/);
  assert.match(asked.html, /To send your prints\./);
  assert.match(asked.html, /Paint Terms/);

  const paint = await w.connect(b, w.paint);
  assert.equal(paint.identity.email, "min@example.com", "required, and shown as such");
  assert.ok(!("name" in paint.identity), "optional and not ticked");
  const notes = await w.connect(b, w.notes);
  assert.ok(!("email" in notes.identity) && !("email_verified" in notes.identity) && !("name" in notes.identity));
  assert.ok(notes.identity.principal_id);

  // Sharing changed later takes effect on the application's next question, both ways.
  await b.post("/apps/notes/sharing", { share: ["email", "name"] });
  const now = (await w.appCall(w.notes, "session", {}, notes.session)).body;
  assert.equal(now.email, "min@example.com");
  assert.ok(!("name" in now), "Notes never asked for a name, so ticking it by hand shares nothing");
  await b.post("/apps/notes/sharing", {});
  assert.ok(!("email" in (await w.appCall(w.notes, "session", {}, notes.session)).body));
  await b.post("/apps/paint/sharing", {});
  assert.equal((await w.appCall(w.paint, "session", {}, paint.session)).body.email, "min@example.com", "a required attribute cannot be unticked by hand");
});

test("the second sign-in asks nothing", async () => {
  const b = await w.person("again@example.com");
  await w.connect(b, w.paint);
  assert.ok((await b.get(w.startSignIn(w.paint).path)).location!.startsWith(`${w.paint.callback}?code=apc_`));
});

test("a signed-out person signs in on the way and ends up back at the application", async () => {
  await w.connect(await w.person("way@example.com"), w.paint);
  const b = w.browser();
  const { path } = w.startSignIn(w.paint);
  const login = (await b.get(path)).location!;
  const page = await b.get(login);
  assert.match(page.html, /Sign in to continue to Paint/);
  assert.match(page.headers.get("content-security-policy")!, /form-action 'self'[^;]*https:\/\/paint\.example/, "the browser lets the form end at the application");
  const next = await b.submit(login, "/signin", { email: "way@example.com", password: "correct horse battery" });
  assert.equal(next.location, path);
  assert.ok((await b.get(next.location!)).location!.startsWith(w.paint.callback));
});

test("people are sent only to addresses the application registered", async () => {
  const b = await w.person("redirect@example.com");
  await w.connect(b, w.paint);
  for (const redirect_uri of ["https://evil.example/callback", `${w.paint.callback}/`, `${w.paint.callback}?x=1`, w.notes.callback, "https://paint.example.evil.example/callback", "http://paint.example/callback", ""]) {
    for (const who of [b, w.browser()]) {
      const r = await who.get(w.startSignIn(w.paint, { redirect_uri }).path);
      assert.deepEqual([r.status, r.location], [400, null], redirect_uri);
    }
  }
  const doubled = await b.get(`${w.startSignIn(w.paint).path}&redirect_uri=https%3A%2F%2Fevil.example`);
  assert.equal(doubled.status, 400);
  assert.equal((await b.get(w.startSignIn(w.paint, { application: "unknown" }).path)).status, 400);
  assert.equal((await b.get(w.startSignIn(w.paint, { application: "island" }).path)).status, 400, "an application with its own accounts cannot use this");
  assert.equal((await b.get(w.startSignIn(w.paint, { code_challenge_method: "plain" }).path)).status, 400);
});

test("one application cannot use another's codes or sessions, and a code works once", async () => {
  const b = await w.person("isolated@example.com");
  const paint = await w.connect(b, w.paint);
  await w.connect(b, w.notes);
  assert.equal((await w.appCall(w.notes, "session", {}, paint.session)).status, 403);
  assert.equal((await w.appCall(w.paint, "session", {}, paint.session, "abc_made-up")).status, 401);
  assert.equal((await w.appCall(w.paint, "sign-in/token", { code: paint.code, code_verifier: paint.verifier, redirect_uri: w.paint.callback })).status, 400, "used");
  const { path, verifier } = w.startSignIn(w.paint);
  const code = new URL((await b.get(path)).location!).searchParams.get("code")!;
  assert.equal((await w.appCall(w.notes, "sign-in/token", { code, code_verifier: verifier, redirect_uri: w.notes.callback })).status, 400, "another application's code");
  assert.equal((await w.appCall(w.paint, "session", {}, paint.session)).status, 200);
});

test("an application sign-in ends when the application ends it, or when the person signs out here", async () => {
  const b = await w.person("ends@example.com");
  const [paint, notes] = [await w.connect(b, w.paint), await w.connect(b, w.notes)];
  assert.equal((await w.appCall(w.paint, "sign-out", {}, paint.session)).status, 200);
  assert.equal((await w.appCall(w.paint, "session", {}, paint.session)).status, 401);
  assert.equal((await w.appCall(w.notes, "session", {}, notes.session)).status, 200);
  await b.post("/signout");
  assert.equal((await w.appCall(w.notes, "session", {}, notes.session)).status, 401);
});

test("nobody can see or change another person's connection", async () => {
  const [ann, bob] = [await w.person("ann.c@example.com"), await w.person("bob.c@example.com")];
  const session = (await w.connect(ann, w.paint)).session;
  assert.match((await bob.get("/apps/paint")).html, /Not connected/);
  assert.equal((await bob.post("/apps/paint/remove")).location, "/apps/paint");
  assert.equal((await w.appCall(w.paint, "session", {}, session)).status, 200);
  assert.equal(w.paint.received.length, 0);
});

test("a new application needs a file in the registry and nothing else", async () => {
  const file = join(w.registryDir, "third.json");
  const manifest = JSON.parse(readFileSync(join(w.registryDir, "notes.json"), "utf8"));
  const third = { ...w.notes, id: "third", callback: "https://third.example/callback", secret: "" };
  writeFileSync(file, JSON.stringify({ ...manifest, id: "third", name: "Third", redirect_uris: [third.callback] }));
  await w.restart();
  third.secret = (await register(operator.client, w.authority.tenant, operator.session, w.portal.registry.get("third")!)).secret!;
  assert.equal((await register(operator.client, w.authority.tenant, operator.session, w.portal.registry.get("third")!)).secret, null, "registering again changes nothing");
  const b = await w.person("third@example.com");
  assert.equal((await w.connect(b, third)).identity.tenant_id ?? "consumers", "consumers");
  assert.match((await b.get("/apps")).html, /Third/);
  rmSync(file);
});

test("deep links and the directory show each application's own page, and say so when it is not connected to Boundry", async () => {
  const b = await w.person("deep@example.com");
  assert.match((await b.get("/apps/island")).html, /Not connected to your Boundry account/);
  assert.match((await b.get("/legal/apps/paint")).html, /Paint Terms/);
  assert.equal((await b.get("/apps/nothing")).status, 404);
});
