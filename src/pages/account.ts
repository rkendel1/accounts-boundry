import type { Config } from "../config.ts";
import type { Document, Version } from "../legal.ts";
import { ATTENTION_AFTER } from "../lifecycle.ts";
import type { SignedIn } from "../portal.ts";
import { ATTRIBUTES, type Application, type Attribute, type Registry } from "../registry.ts";
import type { BrowserSession, Connection, LifecycleRequest, Step } from "../store.ts";
import { icon } from "./public.ts";
import { alert, away, card, checkbox, day, field, html, link, moment, page, section, submit, type Html } from "./view.ts";

const who = (s: SignedIn) => ({ name: s.account.name, email: s.account.email });
const saved = (text: string | null) => (text ? alert("success", text) : null);

export const overview = (s: SignedIn, connected: Array<{ app: Application; connection: Connection }>, open: LifecycleRequest[]) => page({ title: "Overview", at: "/overview", signedIn: who(s) }, html`
<h1>${s.account.name ? `Hello, ${s.account.name}` : "Your Boundry account"}</h1>
${open.map((r) => alert("info", r.type === "export" ? "Your export is being prepared" : `${r.steps[0]?.name ?? "An app"} is removing your data`, html`<p>${link(r.type === "export" ? "/privacy" : `/apps/${r.steps[0]?.target}`, "See progress")}</p>`))}
${section("Your apps", connected.length ? html`<ul class="accounts-list">${connected.map(({ app }) => html`<li>${icon(app)}<div><h3>${link(`/apps/${app.id}`, app.name)}</h3><p class="accounts-links">${away(app.links.launch, "Open")}${link(`/apps/${app.id}`, "Manage")}</p></div></li>`)}</ul>` : html`<p>You have not signed in to an app with this account yet. ${link("/apps", "See the Boundry apps")}</p>`)}
${section("Your account", html`<dl class="accounts-facts"><div><dt>Email</dt><dd>${s.account.email}</dd></div><div><dt>Name</dt><dd>${s.account.name || link("/personal", "Add your name")}</dd></div><div><dt>Since</dt><dd>${day(s.account.created_at)}</dd></div></dl>
<p class="accounts-links">${link("/security", "Password and sign-ins")}${link("/privacy", "Export or delete your data")}</p>`)}`);

export const applications = (s: SignedIn, registry: Registry, connections: Connection[]) => {
  const row = (app: Application, status: Html | string) => html`<li>${icon(app)}<div><h3>${link(`/apps/${app.id}`, app.name)}</h3><p>${app.description}</p><p class="accounts-small">${status}</p><p class="accounts-links">${away(app.links.launch, "Open")}${link(`/apps/${app.id}`, "Manage")}</p></div></li>`;
  const mine = registry.all().filter((app) => connections.some((c) => c.application === app.id));
  const others = registry.all().filter((app) => !mine.includes(app));
  return page({ title: "My applications", at: "/apps", signedIn: who(s) }, html`<h1>My applications</h1>
${section("Connected to your account", mine.length ? html`<ul class="accounts-list">${mine.map((app) => { const c = connections.find((c) => c.application === app.id)!; return row(app, c.status === "removing" ? "Removing your data" : html`Connected ${day(c.connected_at)} · last sign-in ${day(c.last_sign_in_at)}`); })}</ul>` : html`<p>None yet. An app appears here when you sign in to it with your Boundry account.</p>`)}
${others.length ? section("Other Boundry apps", html`<ul class="accounts-list">${others.map((app) => row(app, app.identity === "separate" ? "Does not use your Boundry account" : "Not connected"))}</ul>`) : null}`);
};

const retainedList = (s: Step) => (s.retained.length ? html`<ul class="accounts-small">${s.retained.map((r) => html`<li>Kept: ${r.category}${r.reason ? ` — ${r.reason}` : ""}</li>`)}</ul>` : null);
function stepStatus(request: LifecycleRequest, s: Step): string {
  if (s.state === "completed") return `Done ${day(s.finished_at!)}`;
  if (s.state === "failed") return s.detail || "Not done";
  if (Date.parse(request.created_at) + ATTENTION_AFTER < Date.now()) return `Still waiting for ${s.name} since ${day(request.created_at)}. We keep asking, and you can contact support.`;
  if (s.state === "processing") return `${s.name} is working on it`;
  return s.detail || "Waiting";
}
const steps = (request: LifecycleRequest) => html`<ul class="accounts-steps">${request.steps.map((s) => html`<li data-state="${s.state}"><strong>${s.name}</strong><br><span>${stepStatus(request, s)}</span>${retainedList(s)}</li>`)}</ul>`;

export const application = (s: SignedIn, app: Application, connection: Connection | null, removal: LifecycleRequest | undefined, last: LifecycleRequest | undefined, notice: string | null) => {
  const optional = (Object.entries(app.attributes) as Array<[Attribute, { required: boolean; reason: string }]>);
  const active = connection?.status === "active";
  return page({ title: app.name, at: "/apps", signedIn: who(s) }, html`<div class="accounts-title">${icon(app, 72)}<div><h1>${app.name}</h1><p>${app.description}</p></div></div>
${saved(notice)}
<p class="accounts-links">${away(app.links.launch, `Open ${app.name}`)}${app.links.settings ? away(app.links.settings, `Settings in ${app.name}`) : null}${app.links.billing ? away(app.links.billing, "Subscription and purchases") : null}${app.links.support ? away(app.links.support, "Help") : null}${link(`/legal/apps/${app.id}`, "Terms and policies")}</p>
${app.identity === "separate" ? section("Not connected to your Boundry account", html`<p>${app.identity_note!}</p><p>Boundry Accounts holds nothing about how you use ${app.name}, and cannot see or delete it.</p>${app.links.manage_data ? html`<p>${away(app.links.manage_data, `Manage your data in ${app.name}`)}</p>` : null}`) : null}
${removal ? section("Removing your data", html`<p>You can no longer sign in to ${app.name} with this account. This page shows when it says your data is gone.</p>${steps(removal)}`) : null}
${!connection && app.identity === "boundry" ? section("Not connected", html`<p>${app.name} has no access to your account. It asks for it when you sign in there.</p>${last ? html`<p>You last removed it on ${day(last.finished_at!)}.</p>${retainedList(last.steps[0]!)}` : null}`) : null}
${active ? html`${section("What it can see", html`<form method="post" action="/apps/${app.id}/sharing" class="accounts-form"><ul class="accounts-shares">${optional.map(([name, use]) => html`<li>${use.required ? html`<strong>${ATTRIBUTES[name]}</strong> (needed)<br><span class="accounts-small">${use.reason}</span>` : checkbox({ id: `share-${name}`, name: "share", value: name, label: ATTRIBUTES[name], checked: connection.share.includes(name), hint: use.reason })}</li>`)}<li><strong>An account number</strong> (needed)<br><span class="accounts-small">So the app recognizes you. It is not your email address.</span></li></ul>
${optional.some(([, use]) => !use.required) ? submit("Save", "secondary") : null}</form>
<p class="accounts-small">Connected ${moment(connection.connected_at)}. Last sign-in ${moment(connection.last_sign_in_at)}.</p>`)}
${section(`Remove ${app.name}`, html`<p>Ends your access and asks ${app.name} to delete what it holds about you. Your Boundry account and other apps stay as they are.</p><p><a class="stack-button stack-button--danger accounts-action" href="/apps/${app.id}/remove">Remove ${app.name}</a></p>`)}` : null}`);
};

export const removeApplication = (s: SignedIn, app: Application) => page({ title: `Remove ${app.name}`, at: "/apps", signedIn: who(s) }, html`<h1>Remove ${app.name}?</h1>
<ul><li>${app.name} is asked to delete your account there and everything you made in it.</li><li>You are signed out of it right away.</li><li>Your Boundry account and your other apps are not affected.</li></ul>
<p>What ${app.name} deletes cannot be brought back. ${s ? link("/privacy", "Export your data first") : null}</p>
<form method="post" action="/apps/${app.id}/remove" class="accounts-actions">${submit(`Remove ${app.name}`, "danger")}<a href="/apps/${app.id}">Keep it</a></form>`);

export const personal = (s: SignedIn, config: Config, notice: string | null, error?: string) => page({ title: "Personal information", at: "/personal", signedIn: who(s), status: error ? 400 : 200 }, html`<h1>Personal information</h1>${saved(notice)}
${section("Name", html`<form method="post" action="/personal" class="accounts-form">${field({ id: "name", name: "name", label: "Your name", autocomplete: "name", maxlength: 80, value: s.account.name, error, hint: "Shown here, and to an app only if you share it with that app." })}${submit("Save")}</form>`)}
${section("Email", html`<p><strong>${s.account.email}</strong> (confirmed)</p><p>You sign in with this address. It cannot be changed here yet; ${away(`mailto:${config.supportEmail}`, "ask support")} if you are losing access to it.</p>`)}
${section("Messages from us", html`<p>Boundry Accounts only sends what you ask for: links to confirm your address or reset your password. There is no mailing list to leave. Messages from an app are set in that app.</p>`)}`);

export const security = (s: SignedIn, sessions: BrowserSession[], minLength: number, notice: string | null, error?: string) => page({ title: "Security", at: "/security", signedIn: who(s), status: error ? 400 : 200 }, html`<h1>Security</h1>${saved(notice)}
${section("Password", html`${error ? alert("critical", error) : null}<form method="post" action="/security/password" class="accounts-form"><input type="hidden" name="username" autocomplete="username" value="${s.account.email}">
${field({ id: "current", name: "current", label: "Current password", type: "password", autocomplete: "current-password", required: true })}
${field({ id: "password", name: "password", label: "New password", type: "password", autocomplete: "new-password", required: true, minlength: minLength, hint: `At least ${minLength} characters. Every other browser and app is signed out.` })}
${submit("Change password")}</form>`)}
${section("Where you are signed in", html`<ul class="accounts-list accounts-list--plain">${sessions.map((b) => html`<li><div><h3>${b.device}${b.id === s.session.id ? " (this one)" : ""}</h3><p class="accounts-small">Signed in ${moment(b.created_at)} · last used ${moment(b.seen_at)}</p></div>${b.id === s.session.id ? null : html`<form method="post" action="/security/sessions/end"><input type="hidden" name="session" value="${b.id}">${submit("Sign out", "secondary")}</form>`}</li>`)}</ul>
<p class="accounts-small">Signing a browser out also ends the app sign-ins that were made from it.</p>${sessions.length > 1 ? html`<form method="post" action="/security/sessions/end-others">${submit("Sign out everywhere else", "secondary")}</form>` : null}`)}`);

export const privacy = (s: SignedIn, exports: LifecycleRequest[], connected: Application[], deletion: boolean, refusal: LifecycleRequest | undefined, config: Config) => page({ title: "Privacy & data", at: "/privacy", signedIn: who(s) }, html`<h1>Privacy &amp; data</h1>
${refusal ? alert("warning", "Your account was not deleted", html`<p>${refused(refusal.refusal)}</p>`) : null}
${section("What we hold", html`<p>Your email address, your name if you gave it, which apps you connected, which terms you accepted, and the browsers you are signed in on. What you do inside an app is held by that app.</p>`)}
${section("Export your data", html`<p>A file with everything Boundry Accounts holds about you${connected.some((a) => a.lifecycle?.exports) ? `, and what ${connected.filter((a) => a.lifecycle?.exports).map((a) => a.name).join(", ")} can hand over` : ""}.</p>
${exports.map((r) => html`<div class="accounts-box accounts-flow"><p><strong>Requested ${moment(r.created_at)}</strong></p>${steps(r)}<p>${link(`/privacy/export/${r.id}`, r.status === "completed" ? "Download" : "Download what is ready")}${r.finished_at ? html` <span class="accounts-small">· kept until ${day(new Date(Date.parse(r.finished_at) + 7 * 86400_000).toISOString())}</span>` : null}</p></div>`)}
${exports.some((r) => r.status !== "completed") ? null : html`<form method="post" action="/privacy/export">${submit(exports.length ? "Make a new export" : "Export my data", "secondary")}</form>`}`)}
${section("Remove one app", html`<p>Delete what one app holds and keep your account: choose it under ${link("/apps", "My applications")}.</p>`)}
${section("Delete your Boundry account", deletion ? html`<p>Deletes your sign-in and asks every connected app to delete what it holds.</p><p><a class="stack-button stack-button--danger accounts-action" href="/privacy/delete-account">Delete my account</a></p>` : html`<p>Deleting an account here is not available at the moment. ${away(`mailto:${config.privacyEmail}`, "Ask us")} and we do it for you.</p>`)}`);

const refused = (reason: string | null) => ({
  owns_organizations: "This account owns organizations in AuthBoundry, which have to be handed over or removed first. Nothing was deleted.",
  recent_sign_in_required: "We could not confirm the deletion in time. Nothing was deleted; please try again.",
}[reason ?? ""] ?? "The sign-in service did not allow it, and nothing was deleted. Please contact support.");

export const deleteAccount = (s: SignedIn, connected: Application[], error?: string) => page({ title: "Delete your account", at: "/privacy", signedIn: who(s), status: error ? 400 : 200 }, html`<h1>Delete your Boundry account?</h1>
<ul><li>Your sign-in is deleted first. You can’t sign in to any app with it again.</li>
<li>${connected.length ? html`These apps are asked to delete what they hold about you: <strong>${connected.map((a) => a.name).join(", ")}</strong>.` : "No app is connected, so there is nothing for an app to delete."}</li>
<li>We keep a record of which terms you accepted and when, without your name or email address.</li></ul>
<p>This cannot be undone. ${link("/privacy", "Export your data first")}</p>
${error ? alert("critical", error) : null}
<form method="post" action="/privacy/delete-account" class="accounts-form">
${field({ id: "password", name: "password", label: "Your password", type: "password", autocomplete: "current-password", required: true })}
${checkbox({ id: "confirm", name: "confirm", value: "yes", label: "Delete my account and everything in it", required: true })}
${submit("Delete my account", "danger")}<p>${link("/privacy", "Keep my account")}</p></form>`);

export const receipt = (request: LifecycleRequest, url: string, config: Config) => {
  const done = request.status === "completed";
  const title = request.status === "refused" ? "Your account was not deleted" : done ? "Your account is deleted" : "Your account is being deleted";
  return page({ title, at: "auth" }, card(title, html`
${request.status === "refused" ? html`<p>${refused(request.refusal)}</p><p>${link("/signin", "Sign in")}</p>` : html`
<p>${done ? `Everything below was finished on ${day(request.finished_at!)}.` : "Each part below is done only when the system that holds it says so."}</p>${steps(request)}
${done ? null : html`<p>Until this is finished, the address can’t be used for a new account.</p>`}
<p><strong>Keep this link</strong> if you want to check again. It is the only way back to this page:</p><p class="accounts-code"><a href="${url}">${url}</a></p>`}
<p class="accounts-small">Request ${request.id}. Questions: ${away(`mailto:${config.privacyEmail}`, config.privacyEmail)}</p>`));
};

const terms = (due: Array<{ document: Document; version: Version; renewed: boolean }>) => html`${due.map(({ document, version, renewed }) => html`<input type="hidden" name="shown" value="${document.id}@${version.version}@${version.digest}">
<div class="accounts-box accounts-flow"><p><strong><a href="/legal/${document.id}/${version.version}" target="_blank">${document.title}</a></strong> <span class="accounts-small">version ${version.version}, effective ${day(version.effective)}</span></p>${renewed ? html`<p>Changed since you accepted it: ${version.summary}</p>` : null}</div>`)}
${checkbox({ id: "agree", name: "agree", value: "yes", required: true, label: due.length === 1 ? `I have read and accept the ${due[0]!.document.title}` : "I have read and accept these documents" })}`;

export const agreements = (s: SignedIn, due: Parameters<typeof terms>[0], returnTo: string, error?: string) => page({ title: "Terms", at: "auth", status: error ? 400 : 200 }, card(due.some((d) => d.renewed) ? "Our terms have changed" : "Before you start", html`
${error ? alert("critical", error) : null}<form method="post" action="/agreements" class="accounts-form"><input type="hidden" name="return_to" value="${returnTo}">${terms(due)}${submit("Accept and continue")}</form>
<p class="accounts-small">Signed in as ${s.account.email}. You can also ${link("/privacy", "export or delete your data")} without accepting.</p><form method="post" action="/signout">${submit("Sign out", "secondary")}</form>`));

export const connect = (s: SignedIn, app: Application, due: Parameters<typeof terms>[0], connected: boolean, query: string, error?: string) => page({ title: `Continue to ${app.name}`, at: "auth", status: error ? 400 : 200 }, card(connected ? `${app.name}: terms have changed` : `Continue to ${app.name}?`, html`
<p class="accounts-connect">${icon(app)}<span>Signed in as <strong>${s.account.email}</strong></span></p>
${error ? alert("critical", error) : null}
<form method="post" action="/connect" class="accounts-form"><input type="hidden" name="query" value="${query}">
${connected ? null : html`<p>${app.name} will get:</p><ul class="accounts-shares">${(Object.entries(app.attributes) as Array<[Attribute, { required: boolean; reason: string }]>).map(([name, use]) => html`<li>${use.required ? html`<strong>${ATTRIBUTES[name]}</strong><br><span class="accounts-small">${use.reason}</span>` : checkbox({ id: `share-${name}`, name: "share", value: name, label: ATTRIBUTES[name], hint: use.reason })}</li>`)}<li><strong>An account number</strong><br><span class="accounts-small">So it recognizes you next time.</span></li></ul><p class="accounts-small">It does not get your password, your other apps, or anything else in your account.</p>`}
${due.length ? terms(due) : null}${submit(`Continue to ${app.name}`)}</form>
<p>${away(app.links.launch, "Cancel")}</p>`));
