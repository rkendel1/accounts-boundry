# Deploy

Like every other service on the host: `npm run deploy:hetzner` ([`@appport/hetzner-deploy`](https://www.npmjs.com/package/@appport/hetzner-deploy)),
from [`deploy/hetzner/`](../deploy/hetzner). Nothing here has been run on the host yet.

Two containers: `accounts`, on `127.0.0.1:21013` behind Caddy, and `authority`, an AuthBoundry for consumers only. The authority has no
published port and is not on the shared `boundry` network. **It cannot be the AuthBoundry that serves AppBoundry:** one AuthBoundry
database holds one tenant, and passwords are per database, so sharing one would make a business login and a consumer login the same login.

## First time

1. An AuthBoundry image with the accounts support (`AUTHBOUNDRY_ACCOUNTS_ORIGIN` and account deletion) on the host.
2. DNS: `A accounts.boundry.company` to the host.
3. `/opt/boundry/accounts/.env` from `.env.example`. A working MailPort is required: without mail nobody can confirm an address.
4. Secrets, root and 0600, in `/etc/boundry/secrets/`:
   * `accounts.env`: `ACCOUNTS_SECRET` (`openssl rand -hex 32`). Changing it signs everybody out, makes pending exports unreadable and
     changes every application's lifecycle secret.
   * `accounts-authority.env`: `MAILPORT_API_KEY` if MailPort needs one. May be empty, must exist.
5. `docker compose up -d authority` in that directory, then `npm run deploy:hetzner` from a clean checkout.
6. Add `accounts.caddy` to the Caddy configuration, validate, reload.
7. Check `https://accounts.boundry.company/ready`.
8. Back up both volumes, `accounts_data` and `authority_data`, with the host's hourly backup. The deploy copies the volume of
   `accounts` only.

The deploy updates `accounts`. The authority changes when `BOUNDRY_ACCOUNTS_AUTHORITY_IMAGE` does: `docker compose up -d authority`.

## Before each release

Run the tests against the AuthBoundry image being deployed, not only the stand-in:

```sh
AUTHBOUNDRY_SERVER=/path/to/authboundry-server AUTHBOUNDRY_DIR=/path/to/authboundry npm test
```

## Operate

* `/health`: the process answers. `/ready`: so does AuthBoundry.
* Logs are one JSON object per line, without addresses, names or tokens. Watch `lifecycle.unanswered` with high `attempts` (an application
  is not answering a deletion), `lifecycle.undeliverable` and `request.failed`.
* One process only. FeltDB on disk has one writer, and the attempt limits are in memory.
* Restoring a backup brings back accounts deleted since it was made. Compare with the `account_deletion.completed` log lines after a
  restore, and delete them again.
