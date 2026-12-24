import type { Config } from "../config.ts";
import type { Legal } from "../legal.ts";
import { renderText, type Document, type Version } from "../legal.ts";
import type { Application, Registry } from "../registry.ts";
import type { AcceptanceRecord } from "../store.ts";
import { alert, away, card, day, field, html, link, moment, page, raw, section, submit, type Html, type PageOptions } from "./view.ts";

type Who = PageOptions["signedIn"];
const icon = (app: Application, size = 56) => html`<img class="accounts-icon" src="/assets/icons/${app.icon}" width="${size}" height="${size}" alt="">`;
export { icon };

export const home = (registry: Registry, accountsOpen: boolean) => page({ title: "One account for your Boundry apps", wide: true }, html`
<div class="accounts-hero">
<h1>One account for your Boundry apps</h1>
<p class="accounts-lead">See the apps you use, decide what they know about you, and leave any of them whenever you like.</p>
${accountsOpen ? null : html`<p>New accounts are not open yet. The apps work today without one.</p>`}
<p class="accounts-actions">${accountsOpen ? html`<a class="stack-button stack-button--primary accounts-action" href="/signup">Create account</a>` : null}<a class="stack-button stack-button--secondary accounts-action" href="/signin">Sign in</a></p>
<p>${link("/forgot", "Forgot your password?")}</p>
</div>
${section("What it does", html`<ul class="accounts-points">
<li><strong>Sign in once.</strong> Apps that use your Boundry account never see your password.</li>
<li><strong>Share only what an app needs.</strong> You see what it asks for before you connect it.</li>
<li><strong>Leave cleanly.</strong> Remove one app’s data, or your whole account, and see when each part is done.</li></ul>`)}
${section("Boundry apps", html`<ul class="accounts-list">${registry.all().map((app) => html`<li>${icon(app)}<div><h3>${app.name}</h3><p>${app.description}</p><p class="accounts-links">${away(app.links.launch, `Open ${app.name}`)}${link(`/legal/apps/${app.id}`, "Terms and policies")}</p></div></li>`)}</ul>`)}`);

export const signIn = (o: { returnTo: string; app?: Application | undefined; email?: string; error?: Html | null; notice?: Html | null }) => page({ title: "Sign in", at: "auth", status: o.error ? 400 : 200 }, card(o.app ? `Sign in to continue to ${o.app.name}` : "Sign in", html`
${o.error ?? o.notice ?? null}
<form method="post" action="/signin" class="accounts-form"><input type="hidden" name="return_to" value="${o.returnTo}">
${field({ id: "email", name: "email", label: "Email", type: "email", autocomplete: "username", required: true, value: o.email ?? "" })}
${field({ id: "password", name: "password", label: "Password", type: "password", autocomplete: "current-password", required: true })}
${submit("Sign in")}</form>
<p>${link("/forgot", "Forgot your password?")}</p>`, html`New to Boundry? ${link(`/signup?return_to=${encodeURIComponent(o.returnTo)}`, "Create an account")}`));

export const signUp = (o: { minLength: number; email?: string; error?: string; legal: Legal }) => page({ title: "Create your account", at: "auth", status: o.error ? 400 : 200 }, card("Create your Boundry account", html`
${o.error ? alert("critical", o.error) : null}
<form method="post" action="/signup" class="accounts-form">
${field({ id: "email", name: "email", label: "Email", type: "email", autocomplete: "username", required: true, value: o.email ?? "", hint: "We send a link to confirm it is yours." })}
${field({ id: "password", name: "password", label: "Password", type: "password", autocomplete: "new-password", required: true, minlength: o.minLength, hint: `At least ${o.minLength} characters.` })}
${submit("Create account")}</form>
<p class="accounts-small">You will be asked to accept the ${o.legal.documents.filter((d) => d.applies_to === "all" && d.kind === "terms").map((d) => link(`/legal/${d.id}`, d.title))} when you first sign in. The ${o.legal.documents.filter((d) => d.applies_to === "all" && d.kind === "privacy").map((d) => link(`/legal/${d.id}`, d.title))} says what we do with your information.</p>`, html`Already have an account? ${link("/signin", "Sign in")}`));

export const signUpClosed = () => page({ title: "Accounts are not open yet", at: "auth" }, card("Accounts are not open yet", html`
<p>New Boundry accounts will open once the Boundry terms of service and privacy policy are published. Nobody can be asked to agree to something that is not there to read.</p>
<p>The apps work today without a Boundry account.</p><p>${link("/", "See the apps")}</p>`));

export const checkEmail = (email: string) => page({ title: "Check your email", at: "auth" }, card("Check your email", html`
<p>If <strong>${email}</strong> can be used for a new account, a message with a link to confirm it is on its way.</p>
<p>Already have an account with this address? ${link("/signin", "Sign in")} or ${link("/forgot", "reset your password")} instead.</p>
<form method="post" action="/signup/resend"><input type="hidden" name="email" value="${email}">${submit("Send it again", "secondary")}</form>`));

export const verifyEmail = (o: { token: string; email?: string; error?: string }) => page({ title: "Confirm your email", at: "auth", status: o.error ? 400 : 200 }, card("Confirm your email", html`
${o.error ? alert("critical", o.error) : null}
<p>Enter the email and password you signed up with. This makes sure that the account is yours and not one somebody else started with your address.</p>
<form method="post" action="/account/verify-email" class="accounts-form"><input type="hidden" name="token" value="${o.token}">
${field({ id: "email", name: "email", label: "Email", type: "email", autocomplete: "username", required: true, value: o.email ?? "" })}
${field({ id: "password", name: "password", label: "Password", type: "password", autocomplete: "current-password", required: true })}
${submit("Confirm and sign in")}</form>
<p class="accounts-small">Didn’t choose a password here? Then somebody else entered your address. ${link("/forgot", "Set your own password")} first, then use this link again.</p>`));

export const forgot = (sent: string | null) => page({ title: "Reset your password", at: "auth" }, sent === null ? card("Reset your password", html`
<form method="post" action="/forgot" class="accounts-form">${field({ id: "email", name: "email", label: "Email", type: "email", autocomplete: "username", required: true })}${submit("Send a reset link")}</form>`, link("/signin", "Back to sign in"))
  : card("Check your email", html`<p>If there is an account for <strong>${sent}</strong>, a link to choose a new password is on its way.</p>`, link("/signin", "Back to sign in")));

export const resetPassword = (o: { token: string; minLength: number; error?: string }) => page({ title: "Choose a new password", at: "auth", status: o.error ? 400 : 200 }, card("Choose a new password", html`
${o.error ? alert("critical", o.error) : null}
<form method="post" action="/account/reset-password" class="accounts-form"><input type="hidden" name="token" value="${o.token}">
${field({ id: "password", name: "password", label: "New password", type: "password", autocomplete: "new-password", required: true, minlength: o.minLength, hint: `At least ${o.minLength} characters. You will be signed out everywhere.` })}
${submit("Save password")}</form>`));

export const support = (config: Config, registry: Registry, who: Who) => page({ title: "Support", at: "/support", signedIn: who, wide: true }, html`<h1>Support</h1>
${section("Your Boundry account", html`<p>Trouble signing in, with your email address, or with something on this site: ${away(`mailto:${config.supportEmail}`, config.supportEmail)}. Never send us your password.</p><p>${link("/forgot", "Reset your password")}</p>`)}
${section("Your privacy", html`<p>To ask about your information or make a request we do not offer on this site: ${away(`mailto:${config.privacyEmail}`, config.privacyEmail)}. You can export or delete your information yourself under ${link("/privacy", "Privacy & data")}.</p>`, "privacy")}
${section("An app", html`<p>For how an app works, ask the people who make it.</p><ul class="accounts-list">${registry.all().map((app) => html`<li>${icon(app, 40)}<div><h3>${app.name}</h3><p class="accounts-links">${app.links.support ? away(app.links.support, "Get help") : away(app.links.launch, `Open ${app.name}`)}</p></div></li>`)}</ul>`)}`);

// --- legal center ----------------------------------------------------------------------------------------------------------

const scope = (document: Document, registry: Registry) => (document.applies_to === "all" ? "All Boundry apps" : document.applies_to.map((id) => registry.get(id)?.name ?? id).join(", "));
function documentRow(document: Document, legal: Legal, registry: Registry) {
  const current = legal.current(document);
  return html`<li><div><h3>${current ? link(`/legal/${document.id}`, document.title) : document.title}</h3><p class="accounts-small">${scope(document, registry)} · ${current ? html`version ${current.version}, in force since ${day(current.effective)}` : "not published yet"}</p></div></li>`;
}
export const legalCenter = (legal: Legal, registry: Registry, who: Who) => page({ title: "Terms and policies", at: "/legal/accepted", signedIn: who, wide: true }, html`<h1>Terms and policies</h1>
<p class="accounts-lead">What you agree to, and what we do with your information, in every version we have published.</p>
${who ? html`<p>${link("/legal/accepted", "What you have accepted")}</p>` : null}
${section("Boundry", html`<ul class="accounts-list accounts-list--plain">${legal.applying().map((d) => documentRow(d, legal, registry))}</ul>`)}
${registry.all().map((app) => section(app.name, appDocuments(app, legal, registry), app.id))}`);

function appDocuments(app: Application, legal: Legal, registry: Registry) {
  const own = legal.supplements(app.id);
  return html`${own.length ? html`<ul class="accounts-list accounts-list--plain">${own.map((d) => documentRow(d, legal, registry))}</ul>` : null}
${app.external_policies?.length ? html`<p>${app.name} has no terms of its own here. These, on another site, are from the company behind it:</p><ul>${app.external_policies.map((p) => html`<li>${away(p.url, p.title)}</li>`)}</ul>` : null}
${!own.length && !app.external_policies?.length ? html`<p>${app.name} has no terms of its own.</p>` : null}`;
}
export const legalForApp = (app: Application, legal: Legal, registry: Registry, who: Who) => page({ title: `${app.name}: terms and policies`, at: "/legal/accepted", signedIn: who, wide: true }, html`<h1>${app.name}: terms and policies</h1>
${section(app.name, appDocuments(app, legal, registry))}
${app.identity === "boundry" ? section("Your Boundry account", html`<ul class="accounts-list accounts-list--plain">${legal.applying().map((d) => documentRow(d, legal, registry))}</ul>`) : html`<p>${app.name} does not use Boundry accounts today, so the Boundry-wide terms do not govern it.</p>`}
<p>${link("/legal", "All terms and policies")}</p>`);

/** The address of a document applications link to exists before its first version does, and says so. */
export const notPublished = (document: Document) => page({ title: document.title, at: "auth", status: 404 }, card(document.title, html`<p>This document is not published yet.</p><p>${link("/legal", "All terms and policies")}</p>`));

export function legalDocument(document: Document, version: Version, legal: Legal, registry: Registry, who: Who) {
  const status = legal.status(document, version);
  const label = { current: "In force", scheduled: "Not in force yet", archived: "Replaced by a later version" }[status];
  return page({ title: `${document.title} (${version.version})`, at: "/legal/accepted", signedIn: who, wide: true }, html`<article class="accounts-legal">
<h1>${document.title}</h1>
${status !== "current" ? alert("warning", label, html`<p>${legal.current(document) ? link(`/legal/${document.id}`, "Read the version in force") : "No version is in force."}</p>`) : null}
<dl class="accounts-facts"><div><dt>Version</dt><dd>${version.version}</dd></div><div><dt>Status</dt><dd>${label}</dd></div><div><dt>Published</dt><dd>${day(version.published)}</dd></div><div><dt>Effective</dt><dd>${day(version.effective)}</dd></div><div><dt>Applies to</dt><dd>${scope(document, registry)}</dd></div></dl>
<div class="accounts-legal__text">${raw(renderText(version.body))}</div>
<section><h2>Versions</h2><ul class="accounts-versions">${document.versions.map((v) => html`<li>${v === version ? html`<strong>${v.version}</strong>` : link(`/legal/${document.id}/${v.version}`, v.version)} · effective ${day(v.effective)}${v.material ? "" : " · minor change"}<br><span class="accounts-small">${v.summary}</span></li>`)}</ul>
<p class="accounts-small">A published version is never edited. Fingerprint of this text: <code>${version.digest.slice(0, 16)}</code></p></section></article>`);
}

export const accepted = (list: AcceptanceRecord[], legal: Legal, registry: Registry, who: Who) => page({ title: "Legal", at: "/legal/accepted", signedIn: who, wide: true }, html`<h1>Legal</h1>
${section("What you have accepted", list.length ? html`<ul class="accounts-list accounts-list--plain">${list.map((a) => {
    const document = legal.get(a.document);
    const version = document?.versions.find((v) => v.version === a.version);
    return html`<li><div><h3>${version ? link(`/legal/${a.document}/${a.version}`, a.title) : a.title}</h3><p class="accounts-small">Version ${a.version}, accepted ${moment(a.accepted_at)}${a.application ? ` when you connected ${registry.get(a.application)?.name ?? a.application}` : ""}${document && version && legal.status(document, version) === "archived" ? " · since replaced" : ""}</p></div></li>`;
  })}</ul>` : html`<p>Nothing yet.</p>`)}
<p>${link("/legal", "Read all terms and policies")}</p>`);
