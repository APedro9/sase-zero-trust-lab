# SASE lab test Worker (`sase-lab-test`)

> Setup: copy `wrangler.example.toml` to `wrangler.toml` and fill in your team domain, AUD tag and D1 database ID. `wrangler.toml` is git-ignored so your IDs stay out of the repo.

A small Cloudflare Worker that sits behind **Cloudflare Access**. It:

- validates the Access sign-in token (`Cf-Access-Jwt-Assertion`) on every request (signature, issuer, audience, expiry)
- logs every request, allowed or denied, to the D1 database **sase-lab-events**
- gives you endpoints to view those logs and record test results

## Cloudflare resources

| Resource | Name | ID |
|---|---|---|
| D1 database | `sase-lab-events` (Eastern North America) | `<your-d1-database-id>` |
| Table | `access_events` | one row per request to the Worker |
| Table | `test_runs` | one row per lab test you record |

You deploy the Worker from your own computer (step 1).

## 1. Deploy

Requires Node.js 18+.

```bash
cd worker
npm install
npx wrangler login        # opens your browser to sign in to Cloudflare
npx wrangler deploy
```

Wrangler prints the URL, for example `https://sase-lab-test.<your-subdomain>.workers.dev`. This lab's Worker was deployed on 8 December 2026.

### Windows notes (what actually worked)

- Install Node.js with `winget install OpenJS.NodeJS.LTS`, then open a new PowerShell window.
- PowerShell blocks `npm.ps1` by default. Use `npm.cmd` and `npx.cmd` instead of changing the execution policy.
- With Gateway TLS inspection on, Node.js doesn't trust the Gateway certificate. Point it at the one the client installed, then reopen PowerShell:
  `[Environment]::SetEnvironmentVariable("NODE_EXTRA_CA_CERTS", "$env:PROGRAMDATA\Cloudflare\installed_cert.pem", "User")`
- Newer npm holds back install scripts. Review and approve the two Wrangler needs: `npm.cmd install-scripts approve esbuild`, `npm.cmd install-scripts approve workerd`, then `npm.cmd rebuild esbuild workerd`.
- Windows `curl.exe` fails its revocation check on Gateway-issued certificates. Use `curl.exe --ssl-no-revoke`.

> Until you finish step 2 every request returns **403**. That's expected: the Worker refuses anything without a valid Access token.

## 2. Put Cloudflare Access in front of it

1. Dashboard → **Workers & Pages** → `sase-lab-test` → **Settings** → **Domains & Routes**.
2. Next to `workers.dev`, click **Enable Cloudflare Access**. The account-wide Access setting on the Workers & Pages overview only covers preview URLs, not this address, so this per-Worker step is required.
3. Click **Manage Cloudflare Access** and set the policy to allow only your email (or your IdP group).
4. Get the two values the Worker needs:
   - **AUD tag:** Zero Trust → **Access controls** → **Applications** → edit the app → **Additional settings** → copy **Application Audience (AUD) Tag**.
   - **Team domain:** Zero Trust → **Settings** → your team name. The domain is `https://<team-name>.cloudflareaccess.com`.
5. Put them in `wrangler.toml` under `[vars]`, replacing the whole placeholder including its `< >`. The value must look like `POLICY_AUD = "3f9a...(your 64-character tag)"`; leaving the brackets in makes the Worker reject every valid token with `invalid_jwt:ERR_JWT_CLAIM_VALIDATION_FAILED`. Then redeploy:

```bash
npx wrangler deploy
```

## 3. Endpoints

All require a valid Access token. In a browser, Access handles sign-in for you.

| Method | Path | What it does |
|---|---|---|
| GET | `/` | Shows your identity as Access sees it (email, token issue/expiry, edge location) |
| GET | `/events` | Last 50 logged requests. `?decision=deny`, `?limit=200` |
| GET | `/tests` | Last 50 test runs. `?component=Access` |
| POST | `/tests` | Record a test result (JSON body below) |

Record a test (from the browser dev tools console while signed in, or with a service token):

```js
fetch("/tests", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    test_id: "ACC-01",
    component: "Access",
    description: "Allowed user can reach the app",
    expected: "200 with my email",
    actual: "200, email shown",
    result: "pass",          // pass | fail | blocked | skip
    notes: "Chrome, home network"
  })
}).then(r => r.json()).then(console.log)
```

## 4. Test plan

| ID | Test | How | Expected | Where to check |
|---|---|---|---|---|
| ACC-01 | Allowed user gets in | Open the Worker URL, sign in with the allowed email | 200 and your email shown at `/` | `/events?decision=allow` |
| ACC-02 | Unlisted user is blocked by Access | Sign in with an email not in the policy (private window) | Access "not authorized" page; request never reaches the Worker | Zero Trust → **Logs** → **Access** |
| ACC-03 | No token → Worker denies | `curl -i <worker-url>` with Access turned **off** for a moment, or hit the Worker another way that skips Access | 403 from the Worker | `/events?decision=deny` with reason `missing_jwt` |
| ACC-04 | Forged token → Worker denies | `curl -i -H "Cf-Access-Jwt-Assertion: abc.def.ghi" <worker-url>` (with Access off) | 403 | reason starts with `invalid_jwt` |
| ACC-05 | Wrong audience → Worker denies | Set `POLICY_AUD` to a wrong value, redeploy, sign in | 403 even though Access let you in | reason `invalid_jwt:ERR_JWT_CLAIM_VALIDATION_FAILED` |
| ACC-06 | Session expiry | Set the Access app session to 15 min, wait, reload | Re-authentication prompt | token_expires at `/` |
| ACC-07 | Country/geo rule | Add a policy rule requiring your country, test over a VPN from another country | Blocked by Access | Access logs |

ACC-03 to ACC-05 prove **defense in depth**: even if someone gets around Access, the Worker doesn't trust the request.

Turn Access back on (and fix `POLICY_AUD`) after each of those tests.

### Results (8 December 2026)

- **ZT-06 / ACC-01:** pass. Main email signed in with PIN; Worker logged `allow` with the email.
- **ZT-07 / ACC-02:** pass. Spare email got no PIN (Cloudflare doesn't email unlisted addresses, to prevent account enumeration); a made-up code showed "That account does not have access"; no spare-email rows reached the Worker.
- **ZT-12 / ACC-03 and ACC-05:** pass. `missing_jwt` denials before Access was on, including an unknown request from Cloudflare's Seattle location 3 minutes after deployment; `invalid_jwt` denials while the AUD value was wrong.
- **Observations:** the login page was served from `<random-name>.cloudflareaccess.com` rather than the team domain (token issuer still validated as `<team-name>`); the token lasted 12 hours against an 8-hour policy; the "Cloudflare" login method was offered alongside one-time PIN.

## 5. Query the log directly

You can also run these in the dashboard: **Storage & databases** > **D1 SQL Database** > `sase-lab-events` > **Console**.

```bash
npx wrangler d1 execute sase-lab-events --remote \
  --command "SELECT ts, decision, reason, user_email, country, path FROM access_events ORDER BY id DESC LIMIT 20"

npx wrangler d1 execute sase-lab-events --remote \
  --command "SELECT decision, reason, COUNT(*) n FROM access_events GROUP BY decision, reason"
```

## Files

- `src/index.js`: the Worker
- `wrangler.example.toml`: Worker settings and the D1 binding (copy to `wrangler.toml`)
- `schema.sql`: the database tables (already created; kept so you can rebuild)
- `package.json`: dependencies (`jose` for token checks, `wrangler` for deploys)

## Notes

- Never trust an email header on its own. The Worker reads the email only from a token it has verified.
- The logs contain IP addresses and emails. It's your own lab data, but delete rows you don't need: `DELETE FROM access_events WHERE ts < '2026-12-01'`.
