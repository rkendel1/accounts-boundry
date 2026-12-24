/** HTML as tagged templates: every interpolated value is escaped unless it is already HTML. */
import { html as stack } from "@stack-ui/core/html";
import { THEME_INIT_SCRIPT } from "@stack-ui/core/theme";
import { escapeHtml } from "../legal.ts";
import type { Reply } from "../http.ts";

export class Html {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString() {
    return this.value;
  }
}
type Child = Html | string | number | null | undefined | false | Child[];
const render = (child: Child): string => (child === null || child === undefined || child === false ? "" : Array.isArray(child) ? child.map(render).join("") : child instanceof Html ? child.value : escapeHtml(String(child)));
export const html = (strings: TemplateStringsArray, ...values: Child[]) => new Html(strings.reduce((out, part, i) => out + part + (i < values.length ? render(values[i]) : ""), ""));
export const raw = (value: string) => new Html(value);

// The shared foundation's components, so controls and messages look and behave as they do everywhere else in the family.
const components = stack as Record<string, (props: any) => string>;
export const alert = (tone: "info" | "success" | "warning" | "critical", title: string, body: Child = null) =>
  raw(components.Alert!({ tone, title }).replace(/(<p class="stack-alert__title">[\s\S]*?<\/p>)/, (match) => `${match}${render(body) ? `<div class="stack-alert__body accounts-flow">${render(body)}</div>` : ""}`));
export const field = (props: { id: string; name: string; label: string; type?: string; value?: string; hint?: string; error?: string | undefined; required?: boolean; autocomplete?: string; maxlength?: number; minlength?: number }) =>
  raw(components.TextField!({ ...props, className: "accounts-field" }).replace(/<input /, `<input ${props.autocomplete ? `autocomplete="${escapeHtml(props.autocomplete)}" ` : ""}${props.type === "email" ? 'autocapitalize="none" spellcheck="false" ' : ""}`));
export const checkbox = (props: { id: string; name: string; label: string; value?: string; checked?: boolean; required?: boolean; hint?: string }) => raw(components.Checkbox!({ ...props, className: "accounts-check" }));
export const submit = (label: string, variant: "primary" | "secondary" | "danger" = "primary") => raw(components.Button!({ label, type: "submit", variant, className: "accounts-action" }));
export const mark = () => raw(components.BrandMark!({ className: "accounts-mark", idPrefix: "accounts-mark" }));
export const themeSwitch = () => raw(components.ThemeSwitch!({ id: "theme" }));
export const link = (href: string, label: string) => html`<a href="${href}">${label}</a>`;
/** A link to another site. */
export const away = (href: string, label: string) => html`<a href="${href}" rel="noopener">${label}</a>`;
export const day = (value: string) => new Date(value.length === 10 ? `${value}T00:00:00Z` : value).toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
export const moment = (value: string) => html`<time datetime="${value}">${new Date(value).toLocaleString("en-US", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" })} UTC</time>`;

const NAV = [["/overview", "Overview"], ["/apps", "My applications"], ["/personal", "Personal information"], ["/security", "Security"], ["/privacy", "Privacy & data"], ["/legal/accepted", "Legal"], ["/support", "Support"]] as const;

export interface PageOptions { title: string; at?: string; signedIn?: { name: string; email: string } | null; status?: number; wide?: boolean; headers?: Record<string, string | string[]> }

export function page(options: PageOptions, body: Html): Reply {
  const who = options.signedIn;
  const document = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${options.title} · Boundry Accounts</title>
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/assets/tokens.css">
<link rel="stylesheet" href="/assets/core.css">
<link rel="stylesheet" href="/assets/app.css">
<script>${raw(THEME_INIT_SCRIPT)}</script>
<script src="/assets/theme.js" defer></script>
</head>
<body>
<a class="accounts-skip" href="#main">Skip to content</a>
<header class="accounts-header"><div class="accounts-header__inner">
<a class="accounts-brand" href="${who ? "/overview" : "/"}">${mark()}<span>Boundry <span class="accounts-brand__what">Accounts</span></span></a>
${who
    ? html`<form method="post" action="/signout" class="accounts-header__end"><span class="accounts-who">${who.name || who.email}</span>${submit("Sign out", "secondary")}</form>`
    : options.at === "auth" ? null : html`<div class="accounts-header__end"><a href="/signin">Sign in</a><a class="stack-button stack-button--primary accounts-action accounts-wide-only" href="/signup">Create account</a></div>`}
</div></header>
<div data-stack-shell class="accounts-frame${who ? " accounts-frame--signed-in" : ""}${options.wide ? " accounts-frame--wide" : ""}">
${who ? html`<nav class="accounts-nav" aria-label="Your account"><ul>${NAV.map(([href, label]) => html`<li><a href="${href}"${options.at === href ? raw(' aria-current="page"') : null}>${label}</a></li>`)}</ul></nav>` : null}
<main id="main" tabindex="-1">${body}</main>
</div>
<footer class="accounts-footer"><div class="accounts-footer__inner">
<ul><li><a href="/legal">Terms and policies</a></li><li><a href="/support#privacy">Privacy contact</a></li><li><a href="/support">Support</a></li></ul>
${themeSwitch()}
<p>Boundry Accounts is for people who use Boundry apps. Running a business on Boundry? ${away("https://appboundry.com", "Go to AppBoundry")}.</p>
</div></footer>
</body>
</html>`;
  return { status: options.status ?? 200, body: document.value, ...(options.headers ? { headers: options.headers } : {}) };
}
/** One narrow card: sign-in, sign-up and the steps around them. */
export const card = (title: string, body: Html, foot: Html | null = null) => html`<section class="accounts-card accounts-flow"><h1>${title}</h1>${body}</section>${foot ? html`<p class="accounts-below">${foot}</p>` : null}`;
export const section = (title: string, body: Html, id?: string) => html`<section class="accounts-section accounts-flow"${id ? html` id="${id}"` : null}><h2>${title}</h2>${body}</section>`;
export const message = (options: PageOptions, title: string, body: Html): Reply => page({ at: "auth", ...options }, card(title, body));
