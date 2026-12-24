# Boundry Accounts

The consumer account portal for Boundry applications, for `https://accounts.boundry.company`: one place to sign in, see which
applications you use, decide what they know about you, read what you agreed to, and leave.

AppBoundry's business customers and developers are not here. They have their own site and their own identities.

| | |
|---|---|
| Identity | [AuthBoundry](https://authboundry.com). This portal issues no identities, passwords or sessions of its own |
| What it stores | Name, connections, sharing choices, accepted terms, sealed browser sessions, deletion and export requests (FeltDB, on disk) |
| Applications | One JSON file each in [`registry/`](registry) |
| Terms and policies | Versioned text in [`legal/`](legal), pinned by digest |
| Stack | Node 26, TypeScript run directly, server-rendered pages, `@stack-ui` tokens and components. No build step |

## Status

What works, what waits for something, and what does not exist: [docs/STATUS.md](docs/STATUS.md). In short: the portal is
complete against an AuthBoundry that has the accounts support; **sign-up stays closed until Boundry-wide terms and a privacy
policy are published here**; Color Anything and BECOME are listed but do not use Boundry accounts yet.

## Run

Needs Node 26.

```sh
npm install
npm test              # against an in-process stand-in for AuthBoundry
npm run check         # types
npm run validate      # registry and legal documents
npm run conformance   # the design foundation's check on every page
```

With `AUTHBOUNDRY_SERVER` (a built `authboundry-server`) and `AUTHBOUNDRY_DIR` (its checkout) set, the same tests run against
the real authority.

## Read next

* [docs/INTEGRATION.md](docs/INTEGRATION.md): connect an application
* [docs/LEGAL.md](docs/LEGAL.md): publish a policy
* [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): run it on the Hetzner host
* [docs/STATUS.md](docs/STATUS.md): findings, decisions, gaps
