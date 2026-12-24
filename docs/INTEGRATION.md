# Connect an application

Accounts knows who somebody is and what they agreed to share. The application keeps its product and its data.

## 1. Register

Add `registry/<id>.json` and an icon in `registry/icons/`, by pull request. Nothing else in this repository names an application.

```json
{
  "id": "example",
  "name": "Example",
  "description": "One sentence for people.",
  "icon": "example.svg",
  "identity": "boundry",
  "links": {
    "launch": "https://example.com/",
    "settings": "https://example.com/settings",
    "billing": "https://example.com/billing",
    "support": "https://example.com/help"
  },
  "attributes": {
    "email": { "required": true, "reason": "To send your orders." },
    "name": { "required": false, "reason": "To sign your work." }
  },
  "redirect_uris": ["https://example.com/api/auth/authboundry/callback"],
  "lifecycle": { "url": "https://example.com/boundry/lifecycle", "exports": true, "secret_generation": 1 }
}
```

* `attributes`: `email` and `name` are all there is. Ask only for what the application needs; the reason is shown to people. What is
  optional is unticked until they tick it.
* `redirect_uris`: exact addresses, https. No wildcards, no prefixes.
* `links.settings`, `billing`, `support`: only if they exist. Accounts shows a link when there is one and says nothing otherwise.
* `identity: "separate"` lists an application that keeps its own accounts. It needs `identity_note` (one sentence saying what it does
  use) and takes no `redirect_uris` or `lifecycle`.

An operator then registers it at AuthBoundry and hands over two secrets:

```sh
node src/cli.ts register example      # its return addresses, and its check credential (shown once)
node src/cli.ts app-secret example    # the secret that signs deletion and export requests
```

## 2. Sign people in

The protocol is AuthBoundry's application sign-in (authorization code, PKCE S256), served from Accounts' address so that Accounts
can ask for consent and apply it.

**FeltKit** needs configuration only:

```ts
authority: {
  url: "https://accounts.boundry.company",
  application: "example",
  checkCredential: "credential-ref:authboundry-check",
  executor: { principal: "agent:example" },
  signIn: { roles: ["member"] },
}
```

**Anything else:**

1. Send the browser to `GET https://accounts.boundry.company/_authboundry/applications/sign-in` with `application`, `redirect_uri`,
   `state`, `code_challenge` and `code_challenge_method=S256`. Bind `state` to the browser with a cookie.
2. It comes back with `code` and `state`. Check `state`.
3. From the server, within a minute, `POST /_authboundry/applications/sign-in/token` with `{code, code_verifier, redirect_uri}` and
   the header `x-authboundry-check-credential`. The answer:

   ```json
   { "principal_id": "prn_…", "session": "aps_…", "expires_at": 1798185949, "email": "…", "email_verified": true, "name": "…" }
   ```

   `email` and `name` are present only if shared. Key data by `principal_id`, never by email.
4. While the person is using the application, `POST /_authboundry/applications/session` with the same header and
   `x-authboundry-principal-session: aps_…`. 200 has the same fields as they are now; 401 means signed out, removed or deleted: end your
   session. An `aps_` session lasts at most 12 hours. Keep it on the server.
5. To sign out, `POST /_authboundry/applications/sign-out` with both headers.

## 3. Delete and export

Accounts sends `POST <lifecycle.url>`, signed as in [Standard Webhooks](https://www.standardwebhooks.com) (`webhook-id`,
`webhook-timestamp`, `webhook-signature`, HMAC-SHA256 over `id.timestamp.body`). Verify it, and refuse timestamps older than five minutes.

```json
{
  "type": "account.deletion.requested",
  "request_id": "req_…",
  "application": "example",
  "principal_id": "prn_…",
  "scope": "application",
  "requested_at": "2026-12-24T12:00:00.000Z"
}
```

`type` is `account.deletion.requested` or `account.export.requested`. `scope` is `application` (they removed this application) or
`account` (they deleted their Boundry account); the application does the same for both.

Answer 200 when it is **done**, or 200/202 while it is being worked on. `request_id` must be the one received:

```json
{ "request_id": "req_…", "status": "completed", "retained": [{ "category": "Invoices", "reason": "Tax law, 7 years" }] }
{ "request_id": "req_…", "status": "processing" }
{ "request_id": "req_…", "status": "completed", "data": { "anything": "for an export, at most 10 MB" } }
```

* Say `completed` only after the data is gone. Accounts shows it to the person as fact.
* List in `retained` what must be kept, and why. The person sees it.
* Expect the same `request_id` more than once. Nobody by that id is also `completed`.
* No valid answer, or `processing`: asked again after 1, 5 and 15 minutes, 1 and 6 hours, then daily. Deletions never expire; after
  seven days the person is told it is still waiting. An export goes ahead without an application that has not answered in seven days.
* Until a deletion is completed the person cannot connect the application again, so an old request never deletes new data.

## 4. Link here

| For | Address |
|---|---|
| Your application's page (what it sees, remove it) | `/apps/<id>` |
| Terms and policies that govern your application | `/legal/apps/<id>` |
| One document, version in force | `/legal/<document>` |
| Export or delete | `/privacy` |

Terms of your own go in `legal/` with `"applies_to": ["<id>"]`. If acceptance is required, people are asked when they connect,
and again when a material version comes into force ([LEGAL.md](LEGAL.md)).
