/** Routes. Every page works as plain HTML forms; JavaScript is used only to remember the light or dark theme. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { AuthorityUnavailable, FRONTED, SIGN_IN_PATH } from "./authority.ts";
import { sha256 } from "./crypto.ts";
import { HttpError, cookie, localPath, readBody, redirect, send, type Reply } from "./http.ts";
import * as mine from "./pages/account.ts";
import * as open from "./pages/public.ts";
import { alert, html, link, message } from "./pages/view.ts";
import type { Portal, SignedIn } from "./portal.ts";
import type { Attribute } from "./registry.ts";
import { THEME_INIT_SCRIPT } from "@stack-ui/core/theme";
import { Throttle } from "./throttle.ts";

const asset = (specifier: string) => readFileSync(fileURLToPath(import.meta.resolve(specifier)));
const own = (path: string) => readFileSync(new URL(`../public/${path}`, import.meta.url));
const PASSWORD: Record<string, string> = { PASSWORD_TOO_SHORT: "That password is too short.", PASSWORD_TOO_LONG: "That password is too long.", PASSWORD_REUSED: "You used that password recently. Choose another one." };
const MINUTES = 60_000;
const NOTICES: Record<string, string> = { name: "Your name is saved.", sharing: "What you share is saved. The app sees the change the next time it checks.", password: "Your password is changed, and everything else is signed out.", session: "Signed out." };

interface Context { req: IncomingMessage; url: URL; form: URLSearchParams; path: string; ip: string; me: () => Promise<SignedIn | null> }

export function createPortalServer(portal: Portal, log: (event: string, detail: Record<string, unknown>) => void = () => {}): Server {
  const { config, registry, legal, lifecycle, store, authority } = portal;
  const cookieName = config.secure ? "__Host-boundry" : "boundry";
  const throttle = new Throttle();
  const assets: Record<string, { body: Buffer; type: string }> = {
    "/assets/tokens.css": { body: asset("@stack-ui/tokens/tokens.css"), type: "text/css" }, "/assets/core.css": { body: asset("@stack-ui/core/core.css"), type: "text/css" },
    "/assets/app.css": { body: own("app.css"), type: "text/css" }, "/assets/theme.js": { body: own("theme.js"), type: "text/javascript" }, "/assets/favicon.svg": { body: asset("@stack-ui/tokens/brand/boundry-favicon.svg"), type: "image/svg+xml" },
  };
  for (const [name, body] of registry.icons) assets[`/assets/icons/${name}`] = { body, type: name.endsWith(".svg") ? "image/svg+xml" : "image/png" };
  // After a form here the browser may continue to an application; browsers check that redirect against form-action.
  const formTargets = [...new Set(registry.all().flatMap((app) => app.redirect_uris.map((uri) => new URL(uri).origin)))].join(" ");
  const security: Record<string, string> = {
    "content-security-policy": `default-src 'none'; style-src 'self'; script-src 'self' 'sha256-${createHash("sha256").update(THEME_INIT_SCRIPT).digest("base64")}'; img-src 'self' data:; font-src 'self'; form-action 'self' ${formTargets}; frame-ancestors 'none'; base-uri 'none'`,
    "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin", "cross-origin-opener-policy": "same-origin", "permissions-policy": "camera=(), microphone=(), geolocation=()",
    ...(config.secure ? { "strict-transport-security": "max-age=31536000" } : {}),
  };
  const setCookie = (value: string, expiresAt: number) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax${config.secure ? "; Secure" : ""}; Max-Age=${Math.max(0, expiresAt - Math.floor(Date.now() / 1000))}`;
  const dropCookie = () => setCookie("", 0);
  let policy: { min: number; at: number } | null = null;
  const minLength = async () => {
    if (!policy || policy.at < Date.now() - 10 * MINUTES) policy = { min: Number((await authority.call("GET", "/_authboundry/password-policy")).body.min_length) || 12, at: Date.now() };
    return policy.min;
  };
  let canDelete: boolean | null = null;
  const deletionSupported = async () => (canDelete ||= await authority.supportsDeletion());

  const limited = () => { throw new HttpError(429, "Too many attempts. Wait a few minutes and try again."); };
  /** Answers no sooner than this, so that how long it took says nothing about whether an address has an account. */
  const evenly = async <T>(work: Promise<T>): Promise<T> => (await Promise.all([work, new Promise((r) => setTimeout(r, config.responseFloorMs))]))[0] as T;
  const email = (form: URLSearchParams) => {
    const value = (form.get("email") ?? "").trim().toLowerCase();
    return value.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(value) ? value : null;
  };
  const passwordError = (code: string | null) => (code && PASSWORD[code]) || (code ? "That password does not meet the rules." : null);

  /** Sign in at AuthBoundry and open a browser session, or say why not. */
  async function enter(c: Context, address: string, password: string): Promise<{ cookie: string } | { error: "wrong" | "unverified" | "expired" | "deleting" }> {
    const key = sha256(address);
    // Per address and network, and per address from anywhere: guessing is slow, and one stranger cannot lock somebody out.
    if (!throttle.allow(`signin:${key}:${c.ip}`, 10, 15 * MINUTES) || !throttle.allow(`signin-any:${key}`, 100, 15 * MINUTES) || !throttle.allow(`signin-ip:${c.ip}`, 60, 15 * MINUTES)) limited();
    const answer = await evenly(authority.signIn(address, password));
    if ("refused" in answer) return { error: answer.refused === "email_not_verified" ? "unverified" : answer.refused === "password_expired" ? "expired" : "wrong" };
    throttle.clear(`signin:${key}:${c.ip}`);
    const session = await portal.startSession(answer.credential, c.req.headers["user-agent"]);
    if ("refused" in session) return { error: session.refused === "being_deleted" ? "deleting" : "wrong" };
    return { cookie: setCookie(session.cookie, session.expiresAt) };
  }
  const beingDeleted = () => message({ title: "This account is being deleted", status: 409 }, "This account is being deleted", html`<p>A Boundry account with this address was deleted, and an app has not finished removing its data. You can use the address again when it has.</p><p>The link you were given when you deleted the account shows what is left.</p>`);
  const appIn = (returnTo: string) => {
    if (!returnTo.startsWith(`${SIGN_IN_PATH}?`)) return undefined;
    const request = portal.signInRequest(new URL(returnTo, config.publicUrl).searchParams);
    return "refused" in request ? undefined : request.application;
  };
  const toSignIn = (c: Context) => redirect(`/signin?return_to=${encodeURIComponent(c.path + c.url.search)}`);

  /** Pages anybody can see. */
  async function publicRoute(c: Context): Promise<Reply | null> {
    const { path, form, url } = c;
    const get = c.req.method === "GET" || c.req.method === "HEAD";
    const post = c.req.method === "POST";
    const who = async () => { const me = await c.me().catch(() => null); return me && { name: me.account.name, email: me.account.email }; };
    if (get && path === "/") return (await c.me()) ? redirect("/overview") : open.home(registry, legal.ready());
    if (get && path === "/support") return open.support(config, registry, await who());
    if (get && path === "/legal") return open.legalCenter(legal, registry, await who());
    const appLegal = /^\/legal\/apps\/([a-z0-9-]+)$/.exec(path);
    if (get && appLegal) { const app = registry.get(appLegal[1]!); return app ? open.legalForApp(app, legal, registry, await who()) : null; }
    const text = /^\/legal\/([a-z0-9-]+)(?:\/([0-9A-Za-z.-]+))?$/.exec(path);
    if (get && text && text[1] !== "accepted") {
      const document = legal.get(text[1]!);
      const version = document && (text[2] ? document.versions.find((v) => v.version === text[2]) : legal.current(document));
      if (document && !document.versions.length && !text[2]) return open.notPublished(document);
      return document && version ? open.legalDocument(document, version, legal, registry, await who()) : null;
    }
    const receipt = /^\/deletions\/([A-Za-z0-9_-]{43})$/.exec(path);
    if (get && receipt) { const request = await lifecycle.byReceipt(receipt[1]!); return request && mine.receipt(request, `${config.publicUrl}${path}`, config); }

    const returnTo = localPath((post ? form : url.searchParams).get("return_to"), "/overview");
    if (path === "/signin" && get) return (await c.me()) ? redirect(returnTo) : open.signIn({ returnTo, app: appIn(returnTo) });
    if (path === "/signin" && post) {
      const address = email(form);
      const result = address ? await enter(c, address, form.get("password") ?? "") : { error: "wrong" as const };
      if ("cookie" in result) return redirect(returnTo, { "set-cookie": result.cookie });
      if (result.error === "deleting") return beingDeleted();
      const error = result.error === "unverified" ? alert("warning", "Confirm your email first", html`<p>Open the link we sent to ${address}.</p>`)
        : result.error === "expired" ? alert("warning", "Your password has expired", html`<p>${link("/forgot", "Choose a new one")}</p>`)
        : alert("critical", "That email and password do not match an account.");
      const view = open.signIn({ returnTo, app: appIn(returnTo), email: address ?? "", error });
      return result.error === "unverified" ? { ...view, body: String(view.body).replace("</main>", `<form class="accounts-below" method="post" action="/signup/resend"><input type="hidden" name="email" value="${html`${address}`}"><button class="stack-button stack-button--secondary accounts-action" type="submit">Send the link again</button></form></main>`) } : view;
    }
    if (path === "/signup" && !legal.ready()) return open.signUpClosed();
    if (path === "/signup" && get) return (await c.me()) ? redirect("/overview") : open.signUp({ minLength: await minLength(), legal });
    if (path === "/signup" && post) {
      const address = email(form);
      if (!throttle.allow(`signup-ip:${c.ip}`, 20, 60 * MINUTES)) limited();
      if (!address) return open.signUp({ minLength: await minLength(), legal, error: "Enter an email address like name@example.com.", email: form.get("email") ?? "" });
      const result = await evenly(authority.signUp(address, form.get("password") ?? ""));
      if (result.result === "password_rejected") return open.signUp({ minLength: await minLength(), legal, email: address, error: passwordError(result.code)! });
      if (result.result === "failed") return open.signUp({ minLength: await minLength(), legal, email: address, error: "The account could not be created. Try again in a minute." });
      return redirect(`/signup/sent?email=${encodeURIComponent(address)}`);
    }
    if (path === "/signup/sent" && get) return open.checkEmail(email(url.searchParams) ?? "your address");
    if (path === "/signup/resend" && post) {
      const address = email(form);
      if (!address) return redirect("/signup");
      if (!throttle.allow(`mail:${sha256(address)}`, 5, 60 * MINUTES) || !throttle.allow(`mail-ip:${c.ip}`, 30, 60 * MINUTES)) limited();
      await evenly(authority.resendVerification(address));
      return redirect(`/signup/sent?email=${encodeURIComponent(address)}`);
    }
    if (path === "/account/verify-email" && get) return open.verifyEmail({ token: url.searchParams.get("token") ?? "" });
    if (path === "/account/verify-email" && post) {
      const [address, password, token] = [email(form), form.get("password") ?? "", form.get("token") ?? ""];
      const again = (error: string) => open.verifyEmail({ token, email: address ?? "", error });
      if (!address) return again("Enter the email address you signed up with.");
      // The password first: a link followed by someone who did not choose the password must not activate the account.
      let result = await enter(c, address, password);
      if ("error" in result && result.error === "unverified") {
        if (!(await authority.verifyEmail(token))) return again("This link has expired or was already used. Sign in to get a new one.");
        result = await enter(c, address, password);
      }
      if ("cookie" in result) return redirect("/overview", { "set-cookie": result.cookie });
      return result.error === "deleting" ? beingDeleted() : again("That is not the email and password this account was created with.");
    }
    if (path === "/forgot" && get) return open.forgot(null);
    if (path === "/forgot" && post) {
      const address = email(form);
      if (!address) return open.forgot(null);
      if (!throttle.allow(`mail:${sha256(address)}`, 5, 60 * MINUTES) || !throttle.allow(`mail-ip:${c.ip}`, 30, 60 * MINUTES)) limited();
      await evenly(authority.forgotPassword(address));
      return open.forgot(address);
    }
    if (path === "/account/reset-password" && get) return open.resetPassword({ token: url.searchParams.get("token") ?? "", minLength: await minLength() });
    if (path === "/account/reset-password" && post) {
      if (!throttle.allow(`reset-ip:${c.ip}`, 20, 15 * MINUTES)) limited();
      const result = await authority.resetPassword(form.get("token") ?? "", form.get("password") ?? "");
      if (!result.ok) return open.resetPassword({ token: form.get("token") ?? "", minLength: await minLength(), error: passwordError(result.code) ?? "This link has expired or was already used. Ask for a new one." });
      return open.signIn({ returnTo: "/overview", notice: alert("success", "Your password is changed", html`<p>Sign in with the new one.</p>`) });
    }
    return null;
  }

  /** Pages for a signed-in person, about that person only: every id in a request is looked up under their account. */
  async function accountRoute(c: Context, me: SignedIn): Promise<Reply | null> {
    const { path, form } = c;
    const id = me.account.id;
    const get = c.req.method === "GET" || c.req.method === "HEAD";
    const post = c.req.method === "POST";
    const notice = NOTICES[c.url.searchParams.get("saved") ?? ""] ?? null;
    if (path === "/agreements") {
      const back = localPath((post ? form : c.url.searchParams).get("return_to"), "/overview");
      const due = await portal.outstanding(id);
      if (!due.length) return redirect(back);
      if (get) return mine.agreements(me, due, back);
      if (form.get("agree") !== "yes") return mine.agreements(me, due, back, "Tick the box to accept.");
      return (await portal.accept(id, form.getAll("shown"), null)) ? redirect(back) : mine.agreements(me, due, back, "A document changed while you were reading. Please read the version shown now.");
    }
    // Leaving never requires agreeing to anything first.
    const free = path === "/privacy" || path.startsWith("/privacy/") || path === "/legal/accepted" || path === "/connect" || path === SIGN_IN_PATH;
    if (!free && (await portal.outstanding(id)).length) return redirect(`/agreements?return_to=${encodeURIComponent(get ? path : "/overview")}`);

    if (get && path === "/overview") {
      const connected = (await portal.connections(id)).filter((x) => x.status === "active").flatMap((connection) => { const app = registry.get(connection.application); return app ? [{ app, connection }] : []; });
      const waiting = (await store.all("request", { principal: id, status: "in_progress" }));
      return mine.overview(me, connected, waiting);
    }
    if (get && path === "/apps") return mine.applications(me, registry, await portal.connections(id));
    const about = /^\/apps\/([a-z0-9-]+)(\/sharing|\/remove)?$/.exec(path);
    if (about) {
      const app = registry.get(about[1]!);
      if (!app) return null;
      const connection = await portal.connection(id, app.id);
      if (get && !about[2]) {
        const past = (await store.all("request", { principal: id, type: "app_deletion", status: "completed" })).filter((r) => r.steps[0]?.target === app.id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
        return mine.application(me, app, connection, await lifecycle.open(id, "app_deletion", app.id), past, notice);
      }
      if (connection?.status !== "active") return redirect(`/apps/${app.id}`);
      if (post && about[2] === "/sharing") {
        await store.exclusive(`person:${id}`, async () => { const now = await portal.connection(id, app.id); if (now?.status === "active") await store.put("connection", { ...now, share: portal.shared(app, form.getAll("share") as Attribute[]) }); });
        return redirect(`/apps/${app.id}?saved=sharing`);
      }
      if (get && about[2] === "/remove") return mine.removeApplication(me, app);
      if (post && about[2] === "/remove") { await lifecycle.removeApplication(id, app); void lifecycle.tick(); return redirect(`/apps/${app.id}`); }
    }
    if (path === "/personal" && get) return mine.personal(me, config, notice);
    if (path === "/personal" && post) {
      const name = (form.get("name") ?? "").trim();
      if (name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) return mine.personal(me, config, null, "Use at most 80 ordinary characters.");
      await store.exclusive(`person:${id}`, async () => { const now = await store.get("account", id); if (now?.status === "active") await store.put("account", { ...now, name }); });
      return redirect("/personal?saved=name");
    }
    if (path === "/security" && get) return mine.security(me, await portal.sessions(id), await minLength(), notice);
    if (path === "/security/password" && post) {
      if (!throttle.allow(`password:${id}`, 10, 15 * MINUTES)) limited();
      const next = form.get("password") ?? "";
      const result = await authority.changePassword(me.credential, me.account.email, form.get("current") ?? "", next);
      if (!result.ok) return mine.security(me, await portal.sessions(id), await minLength(), null, passwordError(result.code) ?? "Your current password is not right.");
      // AuthBoundry ended every session, this one included; the person just proved who they are, so open a new one here.
      await portal.forgetSessions(id);
      const entered = await enter(c, me.account.email, next);
      return "cookie" in entered ? redirect("/security?saved=password", { "set-cookie": entered.cookie }) : redirect("/signin", { "set-cookie": dropCookie() });
    }
    if (path === "/security/sessions/end" && post) { await portal.endSession(id, form.get("session") ?? ""); return redirect("/security?saved=session"); }
    if (path === "/security/sessions/end-others" && post) {
      for (const s of await portal.sessions(id)) if (s.id !== me.session.id) await portal.endSession(id, s.id);
      return redirect("/security?saved=session");
    }
    if (get && path === "/legal/accepted") return open.accepted(await portal.acceptances(id), legal, registry, { name: me.account.name, email: me.account.email });
    const connectedApps = async () => (await portal.connections(id)).flatMap((x) => registry.get(x.application) ?? []);
    if (get && path === "/privacy") {
      const requests = (await store.all("request", { principal: id })).sort((a, b) => b.created_at.localeCompare(a.created_at));
      const refusal = requests.find((r) => r.type === "account_deletion" && r.status === "refused" && Date.parse(r.created_at) > Date.now() - 86_400_000);
      return mine.privacy(me, requests.filter((r) => r.type === "export").slice(0, 3), await connectedApps(), await deletionSupported(), refusal, config);
    }
    if (path === "/privacy/export" && post) {
      if (!throttle.allow(`export:${id}`, 5, 24 * 60 * MINUTES)) limited();
      await lifecycle.requestExport(id);
      await lifecycle.tick();
      return redirect("/privacy");
    }
    const file = /^\/privacy\/export\/(req_[A-Za-z0-9_-]+)$/.exec(path);
    if (get && file) {
      const request = await store.get("request", file[1]!);
      const data = request?.principal === id && request.type === "export" ? lifecycle.readExport(request) : null;
      return data ? { type: "application/json; charset=utf-8", headers: { "content-disposition": `attachment; filename="boundry-export-${request!.created_at.slice(0, 10)}.json"` }, body: data } : null;
    }
    if (path === "/privacy/delete-account") {
      if (!(await deletionSupported())) return redirect("/privacy");
      const apps = await connectedApps();
      if (get) return mine.deleteAccount(me, apps);
      if (form.get("confirm") !== "yes") return mine.deleteAccount(me, apps, "Tick the box to confirm.");
      if (!throttle.allow(`password:${id}`, 10, 15 * MINUTES)) limited();
      const proof = await authority.signIn(me.account.email, form.get("password") ?? "");
      if ("refused" in proof) return mine.deleteAccount(me, apps, "That is not your password.");
      const { receipt } = await lifecycle.deleteAccount(id, proof.credential);
      const request = await lifecycle.byReceipt(receipt);
      return request?.status === "refused" ? redirect("/privacy") : redirect(`/deletions/${receipt}`, { "set-cookie": dropCookie() });
    }
    if (path === SIGN_IN_PATH && get) return continueTo(c, me);
    if (path === "/connect") {
      const query = post ? form.get("query") ?? "" : c.url.search.slice(1);
      const request = portal.signInRequest(new URLSearchParams(query));
      if ("refused" in request) return stopped(request.refused);
      const { application } = request;
      const connection = await portal.connection(id, application.id);
      const due = await portal.outstanding(id, application.id);
      if (get) return connection?.status === "active" && !due.length ? redirect(`${SIGN_IN_PATH}?${request.query}`) : connection?.status === "removing" ? removing(application.name) : mine.connect(me, application, due, Boolean(connection), String(request.query));
      if (due.length && form.get("agree") !== "yes") return mine.connect(me, application, due, Boolean(connection), String(request.query), "Tick the box to accept.");
      if (!(await portal.accept(id, form.getAll("shown"), application.id))) return mine.connect(me, application, due, Boolean(connection), String(request.query), "A document changed while you were reading. Please read the version shown now.");
      await portal.connect(id, application, form.getAll("share") as Attribute[]);
      return redirect(`${SIGN_IN_PATH}?${request.query}`);
    }
    return null;
  }
  const stopped = (why: string) => message({ title: "This sign-in can’t continue", status: 400 }, "This sign-in can’t continue", html`<p>${why}</p><p>Nothing was shared. Go back to the app and try again.</p>`);
  const removing = (name: string) => message({ title: `${name} is removing your data`, status: 409 }, `${name} is removing your data`, html`<p>You asked for your data to be removed from ${name}. You can connect it again when that is finished.</p><p>${link("/apps", "See progress")}</p>`);

  async function continueTo(c: Context, me: SignedIn): Promise<Reply> {
    const request = portal.signInRequest(c.url.searchParams);
    if ("refused" in request) return stopped(request.refused);
    const connection = await portal.connection(me.account.id, request.application.id);
    if (connection?.status === "removing") return removing(request.application.name);
    if (!connection || (await portal.outstanding(me.account.id, request.application.id)).length) return redirect(`/connect?${request.query}`);
    const answer = await portal.authorize(me, request);
    if ("location" in answer) return redirect(answer.location, { "referrer-policy": "no-referrer" });
    log("application_sign_in.refused", { application: request.application.id, reason: answer.refused });
    return stopped(`Boundry could not sign you in to ${request.application.name}.`);
  }

  async function route(c: Context): Promise<Reply> {
    const { path } = c;
    if (path === "/health") return { type: "application/json", body: '{"status":"ok"}' };
    if (path === "/ready") return (await authority.call("GET", "/health").then((r) => r.status === 200, () => false)) ? { type: "application/json", body: '{"status":"ready"}' } : { status: 503, type: "application/json", body: '{"status":"authority_unavailable"}' };
    const found = assets[path];
    if (found) return { type: `${found.type}${found.type.startsWith("text/") ? "; charset=utf-8" : ""}`, headers: { "cache-control": "public, max-age=3600" }, body: found.body };
    if (path === "/robots.txt") return { type: "text/plain; charset=utf-8", body: "User-agent: *\nDisallow: /deletions/\nDisallow: /account/\n" };
    // An application checks its own address before anybody is asked to sign in.
    if (path === SIGN_IN_PATH && c.req.method === "GET") { const request = portal.signInRequest(c.url.searchParams); if ("refused" in request) return stopped(request.refused); }
    if (path === "/signout" && c.req.method === "POST") { const me = await c.me(); if (me) await portal.endSession(me.account.id, me.session.id); return redirect("/", { "set-cookie": dropCookie() }); }
    const reply = await publicRoute(c);
    if (reply) return reply;
    if (/^\/(overview|apps|personal|security|privacy|agreements|connect|legal\/accepted)(\/|$)/.test(path) || path === SIGN_IN_PATH) {
      const me = await c.me();
      if (!me) return c.req.method === "GET" ? toSignIn(c) : redirect("/signin");
      const mineReply = await accountRoute(c, me);
      if (mineReply) return mineReply;
    }
    return message({ title: "Not found", status: 404 }, "There is no such page", html`<p>${link("/", "Go to the start")}</p>`);
  }

  return createServer(async (req, res) => {
    const started = Date.now();
    let path = "";
    try {
      const url = new URL(req.url ?? "/", config.publicUrl);
      path = url.pathname;
      // Applications' servers, not browsers: JSON in, JSON out, authenticated by AuthBoundry's own credentials.
      if (FRONTED.includes(path) && req.method === "POST") {
        const raw = await readBody(req, 16 * 1024);
        let body: unknown = {};
        try { if (raw) body = JSON.parse(raw); } catch { throw new HttpError(400, "invalid JSON"); }
        const answer = await portal.applicationCall(path, body, req.headers);
        return send(res, { status: answer.status, type: "application/json", body: JSON.stringify(answer.body) }, security);
      }
      if (!["GET", "HEAD", "POST"].includes(req.method ?? "")) throw new HttpError(405, "This address does not accept that request.");
      let form = new URLSearchParams();
      if (req.method === "POST") {
        // Every form here is submitted from here. Browsers always say where a POST comes from.
        if (req.headers.origin !== config.publicUrl) throw new HttpError(403, "This form was not sent from Boundry Accounts. Open the page again and retry.");
        if (!/^application\/x-www-form-urlencoded\b/.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "This address accepts forms only.");
        form = new URLSearchParams(await readBody(req));
      }
      const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim();
      let signedIn: Promise<SignedIn | null> | null = null;
      const context: Context = { req, url, form, path, ip: (config.trustProxy && forwarded) || req.socket.remoteAddress || "unknown", me: () => (signedIn ??= portal.signedIn(cookie(req, cookieName))) };
      send(res, await route(context), security);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : error instanceof AuthorityUnavailable ? 503 : 500;
      if (!(error instanceof HttpError)) log("request.failed", { path, status, error: String(error), ...(status === 500 ? { stack: (error as Error).stack } : {}) });
      if (res.headersSent) return void res.destroy();
      if (FRONTED.includes(path)) return send(res, { status, type: "application/json", body: JSON.stringify({ error: "unavailable", message: error instanceof HttpError ? error.message : "Boundry Accounts cannot answer now" }) }, security);
      const title = status === 503 ? "Sign-in is not available right now" : status === 500 ? "Something went wrong" : "That didn’t work";
      send(res, message({ title, status, headers: status === 503 ? { "retry-after": "30" } : {} }, title, html`<p>${error instanceof HttpError ? error.message : status === 503 ? "We can’t reach the sign-in service. Nothing was changed; try again in a minute." : "The problem is on our side and has been recorded."}</p>`), security);
    } finally {
      if (!path.startsWith("/assets/") && path !== "/health") log("request", { method: req.method, path: path.startsWith("/deletions/") ? "/deletions/…" : path, status: res.statusCode, ms: Date.now() - started });
    }
  });
}
