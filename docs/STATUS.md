# Status

As of 24 December 2026. "Verified" means by the tests in `test/`, against the real AuthBoundry server with the accounts support and
against the stand-in.

## What was found

* **AuthBoundry is sufficient as the only identity provider.** It has sign-up, verification, recovery, password change, sessions, and
  application sign-in with exact return addresses, PKCE and per-application credentials. Missing for this portal were a registration
  for it and a way for a person to delete their account; both are a change to AuthBoundry, not a second provider here.
* **Neither application uses Boundry identity.** Color Anything has its own optional accounts, for playing with a friend. BECOME has no
  Boundry account by design: its privacy promise is that words stay on the phone. They are listed as `separate`.
* **There is no approved Boundry-wide policy.** BECOME has a privacy policy and terms, moved here unchanged. Color Anything has none; it
  is part of StackLive, whose policies are linked.
* **One AuthBoundry holds one audience** (DEPLOYMENT.md), so consumers get a deployment of their own.

## What works

| | Verified by |
|---|---|
| Sign-up, confirmation, sign-in, recovery, password change, sign-out, list and end sessions | `auth.test.ts` |
| Consent, optional attributes, per-application identity, exact return addresses, isolation between applications | `applications.test.ts` |
| Adding an application with a file | `applications.test.ts` |
| Remove one application; delete the account; export; retries, restarts, wrong answers, erasure from disk | `lifecycle.test.ts` |
| Versioned documents, history, renewed acceptance, pinned text | `legal.test.ts` |
| Consumers and business users apart | `separation.test.ts` |

An application on an unmodified FeltKit 0.6.14 was also signed in through Accounts and signed out by removing it.
That run is not part of the tests here.

## What waits

| | For |
|---|---|
| Going live | The AuthBoundry change released; DNS; MailPort; the steps in DEPLOYMENT.md |
| Sign-up | Approved Boundry-wide terms and privacy policy (LEGAL.md) |
| Color Anything on Boundry accounts | A change in Color Anything: sign-in through Accounts, moving existing accounts, a lifecycle endpoint |
| BECOME on Boundry accounts | A decision whether it ever should |

## What does not exist

The portal says so where a person would look for it, or leaves it out.

* **Changing the email address**: AuthBoundry has no such operation.
* **Two-step sign-in, passkeys, signing in with Google or Apple**: not in AuthBoundry's account flow.
* **Subscriptions and purchases**: no shared billing exists. An application can give a link.
* **Communication preferences**: nothing here sends marketing. The page says that.
* **Application-specific preferences**: what an application may see is set here; everything else is in the application, linked.
* **Different ids per application**: AuthBoundry gives every application the same `principal_id` for a person, so two applications could
  compare notes. AuthBoundry would have to issue one per application.
* **Erasing AuthBoundry's own operation history** after a deletion: this portal compacts its database; AuthBoundry does not yet.
