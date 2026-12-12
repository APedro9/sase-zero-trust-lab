# SASE Lab: Cloudflare Zero Trust Setup

Dec 2, 2026 · Adam Pedro

## Overview

This phase puts your lab behind Cloudflare Zero Trust on the free plan, with no inbound ports open on your network. When it's done, your laptop reaches the lab only through Cloudflare, every request is checked against who you are and what device you're on, and every decision is logged.

You will build six things, in this order:

1. **Zero Trust organization + sign-in:** your team name and a login method (one-time PIN to your email).
2. **Cloudflare Tunnel:** `cloudflared` on a lab VM makes an outbound-only connection to Cloudflare.
3. **Access:** an application and policy that decide who can reach each lab service.
4. **Cloudflare One Client (formerly WARP):** on your laptop, sends traffic through Cloudflare and proves which device you're on.
5. **Gateway:** DNS, network and HTTP filtering for everything the laptop does.
6. **Device posture:** checks on the laptop (OS version, firewall, client running) that Access and Gateway policies require.

```mermaid
flowchart LR
  subgraph L["Laptop on public Wi-Fi"]
    C["Cloudflare One Client<br/>client-side enforcement<br/>posture: firewall, OS"]
  end
  subgraph E["Cloudflare edge"]
    G["Gateway<br/>DNS, network, HTTP rules<br/>TLS inspection"] --> A["Access<br/>identity + device posture<br/>12-hour sessions"]
    A --> W["sase-lab-test Worker<br/>checks token, logs to D1"]
  end
  subgraph V["Lab VM on public Wi-Fi"]
    T["cloudflared<br/>outbound-only tunnel"] --> S["Web app :8080 and SSH :22<br/>ufw allows only the VM"]
  end
  C --> G
  A --> T
```

*Every request passes Gateway and Access before it reaches the lab. Neither Wi-Fi network is trusted.*

The laptop sends everything to Gateway. Web traffic goes out to the internet filtered, and lab traffic must also pass Access before it rides the tunnel to the VM.

### Lab assumptions

Change these to match your lab. The rest of the guide uses them.

| Item | Value used in this guide | Notes |
| --- | --- | --- |
| Lab server | Ubuntu VM in VirtualBox (bridged), `192.168.1.103` | Runs `cloudflared`, a web app on port 8080 and SSH on 22 |
| Lab subnet | `192.168.1.0/24` | The network the laptop is on (in this build, public Wi-Fi). The VM's address comes from DHCP, so reserve it on your router (or set it static) so it doesn't change |
| Client device | Your laptop (Windows or macOS) | Runs the Cloudflare One Client |
| Domain | `yourlab.com` (placeholder) | Only needed for public hostnames. Private-network access works without one |
| Team name | `<team-name>` | Becomes `<team-name>.cloudflareaccess.com` |

Open question: do you own a domain on Cloudflare? If not, you can do steps 1, 2 (private network), 4, 5 and 6 without one, and use the `sase-lab-test` Worker on `workers.dev` for Access testing.

## Step 1: Create the Zero Trust organization and sign-in

Your team name and one-time PIN login are the foundation every later step uses. This takes about 10 minutes.

### 1a. Create the organization

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/), select **Zero Trust**.
2. Choose a team name (this lab uses `<team-name>`). Write it down: you type it into the Cloudflare One Client later.
3. Choose the **Zero Trust Free** plan. Cloudflare still asks for payment details, but the free plan isn't charged.
4. Confirm your team domain under **Zero Trust** > **Settings**: `https://<team-name>.cloudflareaccess.com`.

Cloudflare adds its own identity provider by default, so you can already sign in with your Cloudflare account.

### 1b. Add one-time PIN login

One-time PIN emails a code to any address you allow. It's the simplest way to test as several different "users" in a lab.

1. Go to **Zero Trust** > **Integrations** > **Identity providers**.
2. Select **Add new identity provider** > **One-time PIN** > **Save**.

Optional: add GitHub or Google as a second provider later, to practice SSO and to write policies that require a specific login method.

### 1c. Turn on logging

1. Go to **Zero Trust** > **Traffic policies** > **Traffic settings** > **Log traffic activity** and set DNS, Network and HTTP to log all activity.
2. Note where logs live for testing: **Zero Trust** > **Insights** > **Logs** (Access, Gateway DNS, Network and HTTP).

**Check:** visit `https://<team-name>.cloudflareaccess.com`. A "Welcome! Please contact your administrator to enable the Access App Launcher" page means the organization exists. The App Launcher (the portal at your team domain) is off by default. To turn it on: **Access controls** > **Access settings** > **Manage your App Launcher** > **Manage**, add an Allow policy for your email, choose **One-time PIN** on the **Authentication** tab, and save. The page then shows your login with a PIN option.

## Step 2: Connect the lab with Cloudflare Tunnel

The tunnel is an outbound-only connection from your lab VM to Cloudflare, so your home router needs no port forwarding. Your firewall must allow the VM to reach Cloudflare outbound on port 7844.

### 2a. Prepare the lab VM

On `192.168.1.103` (Ubuntu), install a test web app and make sure SSH is running:

```bash
sudo apt update && sudo apt install -y nginx openssh-server
# Move nginx to port 8080 so it matches this guide
sudo sed -i 's/listen 80 default_server;/listen 8080 default_server;/; s/listen \[::\]:80 default_server;/listen [::]:8080 default_server;/' /etc/nginx/sites-available/default
echo '<h1>SASE lab app</h1>' | sudo tee /var/www/html/index.html
sudo systemctl restart nginx
curl -s http://localhost:8080   # should print: <h1>SASE lab app</h1>
```

### 2b. Create the tunnel

1. In the dashboard, go to **Networking** > **Tunnels** > **Create a tunnel**.
2. Name it `lab-tunnel-01` and select **Create Tunnel**.
3. Choose **Debian/Ubuntu**, copy the install command, and run it on the lab VM. It installs `cloudflared` as a service with your tunnel token.
4. Wait for the status to show **Healthy**, then select **Continue**.

The tunnel token works like a password: anyone with it can run your tunnel. Don't paste it into notes, screenshots or Git.

### 2c. Route the private network (no domain needed)

1. Go to **Networking** > **Routes** > **Create route** > **Tunnel CIDR**.
2. Select `lab-tunnel-01`, enter `192.168.1.103/32`, and select **Create route**.
3. Go to **Traffic policies** > **Traffic settings** > **Proxy and inspection**, turn on **Allow Secure Web Gateway to proxy traffic**, and select **TCP**, **UDP** and **ICMP**.

Users can't reach this network yet. That comes in Step 4, when the laptop joins and its split tunnel is set.

### 2d. Publish the web app on a hostname (needs a domain)

Skip this if you don't have a domain on Cloudflare.

1. Open `lab-tunnel-01` > **Routes** > **Add route** > **Published application**.
2. Subdomain `app`, domain `yourlab.com`, service URL `http://localhost:8080`. Save.
3. Add a second route: subdomain `ssh`, service type **SSH**, `localhost:22`.

Warning: a published hostname is open to the whole internet until you add an Access application in Step 3. Do Step 3 right away.

**Check:** on the VM, `sudo systemctl status cloudflared` shows **active (running)**, and the tunnel shows **Healthy** in the dashboard.

### 2e. Close the direct route with the VM's firewall

In a bridged VM, anything on your home network can reach the app directly and skip Cloudflare. Found in testing on 5 December 2026: with the client off, the laptop still loaded the page. cloudflared runs on the VM, so the app only needs to accept connections from the VM itself.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from 192.168.1.103 to any port 8080 proto tcp
sudo ufw allow from 192.168.1.103 to any port 22 proto tcp
sudo ufw enable
sudo ufw status verbose
```

After this, Cloudflare is the only way in, even from your home network. Manage the VM from the VirtualBox console, since SSH from other machines on your network is now blocked.

## Step 3: Control who gets in with Access

Access denies everything by default: a user reaches an application only if they match an Allow policy. You write the policy once and reuse it across every lab application.

### 3a. Create a reusable policy

1. Go to **Zero Trust** > **Access controls** > **Policies** > **Add a policy**.
2. Name `Lab admin`, action **Allow**, session duration **8 hours**.
3. Add a rule: **Include** > **Emails** > your email address.
4. Save.

For testing, add a second email you control (a spare Gmail works) to a separate policy later. That gives you a "wrong user" to test with.

### 3b. Protect the private lab services

These applications work once the laptop runs the Cloudflare One Client (Step 4).

1. Go to **Access controls** > **Applications** > **Create new application** > **Self-hosted and private**.
2. Name `Lab web app`. Select **Add private IP**: IP `192.168.1.103`, port `8080`.
3. Under **Access policies**, select `Lab admin`. Save.
4. Repeat for `Lab SSH`: IP `192.168.1.103`, port `22`, policy `Lab admin`.

The port field takes one port or a range, not a list, so each service is its own application or its own private IP entry.

### 3c. Protect the public hostname (only if you did 2d)

1. **Create new application** > **Self-hosted and private** > **Add public hostname**: `app.yourlab.com`.
2. Policy `Lab admin`. Identity providers: **One-time PIN**.
3. Save, then copy the **Application Audience (AUD) Tag** from **Additional settings**. Your origin uses it to validate the Access token.

### 3d. Protect the test Worker

Deploy the `sase-lab-test` Worker (README saved in this project), then turn on Access for the Worker's own address: **Workers & Pages** > `sase-lab-test` > **Settings** > **Domains & Routes** > **Enable Cloudflare Access** on the `workers.dev` row. The account-wide setting on the Workers overview only covers preview URLs. Attach `Lab admin`, copy the AUD tag into `wrangler.toml` without the `< >`, and redeploy.

**Check:** in a private browser window, open `app.yourlab.com` or the Worker URL. You should get the Access login page, a PIN by email, then the app. Each sign-in appears in **Insights** > **Logs** > **Access**.

## Step 4: Enroll your laptop with the Cloudflare One Client

The client (formerly WARP) is what puts your laptop's traffic on the Cloudflare path, so Gateway can filter it and private lab IPs become reachable.

### 4a. Decide who can enroll devices

1. Go to **Zero Trust** > **Team & Resources** > **Devices** > **Management** tab.
2. Under **Device enrollment permissions**, select **Manage**.
3. Add the `Lab admin` policy and set the login method to **One-time PIN**. Save.

### 4b. Let lab traffic into the tunnel (split tunnels)

By default the client excludes private ranges like `192.168.0.0/16`, so lab traffic would never reach Cloudflare. Carve out only the lab VM's address.

1. Go to **Team & Resources** > **Devices** > **Device profiles** > **General profiles**, edit **Default**.
2. Under **Split Tunnels** (Exclude mode), select **Manage**.
3. Delete `192.168.0.0/16`.
4. Add these back, so everything in `192.168.0.0/16` except the lab stays local:

```csv
range
192.168.0.0/24
192.168.1.0/26
192.168.1.64/27
192.168.1.96/30
192.168.1.100/31
192.168.1.102/32
192.168.1.104/29
192.168.1.112/28
192.168.1.128/25
192.168.2.0/23
192.168.4.0/22
192.168.8.0/21
192.168.16.0/20
192.168.32.0/19
192.168.64.0/18
192.168.128.0/17
```

These 16 ranges cover all of `192.168.0.0/16` except the VM's single address, `192.168.1.103`. Only traffic to the VM goes through Cloudflare; your router, printer and other home devices stay local. If the VM's IP changes, recalculate them.

### 4c. Install and connect the client

1. Download the Cloudflare One Client for your OS from Cloudflare's [downloads page](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/download/) and install it.
2. Open it. On **What would you like to use the Cloudflare One Client for?**, choose **Zero Trust security**.
3. Enter your team name, then sign in with your email and the PIN.
4. The client should show **Connected**.

**Check:** the laptop appears under **Team & Resources** > **Devices** with your email. Then, from the laptop:

```bash
curl http://192.168.1.103:8080     # <h1>SASE lab app</h1>
ssh youruser@192.168.1.103         # SSH login prompt
```

Both go through Cloudflare, not your home network, and both are subject to the `Lab web app` and `Lab SSH` Access applications from Step 3.

**If curl returns "Empty reply from server":** you haven't signed in to Access yet. Only port 80 apps get a browser login page. For port 8080 and SSH, the client shows an **Authentication required** notification, which Windows may hide. Open the client > **Profile** > **Account information** > **Re-authenticate**, sign in with the PIN, and retry. Allow the client's notifications in Windows so you see future prompts.

## Step 5: Filter traffic with Gateway

Gateway is the secure web gateway half of SASE. Build it in three layers: DNS first (easiest, broadest), then network (ports and IPs), then HTTP (full URLs, which needs TLS decryption). All policies live under **Zero Trust** > **Traffic policies** > **Firewall policies**, on the DNS, Network and HTTP tabs.

### 5a. DNS policies

| Order | Name | Selector | Value | Action |
| --- | --- | --- | --- | --- |
| 1 | `DNS-Block-SecurityRisks` | Security Categories in | All security risks | Block |
| 2 | `DNS-Block-Content` | Content Categories in | Questionable Content, Security Risks | Block (start as Allow to watch for false positives) |

In Chrome, turn off **Use secure DNS**, or the browser sends DNS to 1.1.1.1 directly and skips your policies.

### 5b. Network policies (default-deny for the lab)

Gateway network policies allow traffic by default, so add a catch-all block for the lab subnet and put specific allows above it.

| Order | Name | Conditions | Action |
| --- | --- | --- | --- |
| 1 | `NET-Allow-Lab-Admins` | Destination IP in `192.168.1.103/32` **and** User Email in `<your email>` | Allow |
| 2 | `NET-Block-Lab-Default` | Destination IP in `192.168.1.103/32` | Block |

The Access applications from Step 3 still apply on top of this. Gateway checks the network rule first, then Access checks the user against `Lab admin`.

### 5c. HTTP policies and TLS inspection

HTTP policies only see full URLs and file contents if Gateway decrypts HTTPS, which needs a Cloudflare root certificate trusted on the laptop.

1. Generate and activate a Cloudflare root certificate, then let the client install it on the laptop. Follow Cloudflare's [user-side certificates guide](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/user-side-certificates/) for the current steps.
2. Go to **Traffic policies** > **Traffic settings** > **Proxy and inspection** and turn on **Inspect HTTPS requests with TLS decryption**.
3. Add these HTTP policies:

| Order | Name | Selector | Value | Action |
| --- | --- | --- | --- | --- |
| 1 | `HTTP-DoNotInspect-Pinned` | Application in | Do Not Inspect (app type) | Do Not Inspect |
| 2 | `HTTP-Block-SecurityRisks` | Security Categories in | All security risks | Block |
| 3 | `HTTP-Block-Uploads-FileSharing` | Content Categories in File Sharing **and** HTTP Method is POST/PUT |  | Block |

If `git`, Python or Docker start failing with certificate errors, those tools don't use the system certificate store. Add their domains to a Do Not Inspect policy rather than turning off inspection.

**Check:** browse to `malware.testcategory.com`. You should see the Gateway block page, and the query appears in **Insights** > **Logs** > **DNS** as Blocked.

## Step 6: Require a healthy device (posture checks)

Posture checks make the device itself part of every decision: the right user on an unhealthy laptop is still refused.

### 6a. Create the checks

Go to **Zero Trust** > **Reusable components** > **Posture checks** > **Cloudflare One Client checks** > **Add a check**:

| Check | Settings | What it proves |
| --- | --- | --- |
| `Gateway` | (no settings) | The device is enrolled in your organization and connected through the client |
| `Firewall-On` | OS: your laptop's OS, **Enable firewall check** on | The OS firewall is running |
| `OS-Min-Version` | OS: your OS, operator `>=`, your current version | The OS isn't out of date |

Before you rely on them, confirm each one passes: **Team & Resources** > **Devices** > your laptop > **View details** > **Posture checks**.

### 6b. Require them in Access

1. Create a separate policy, `Lab admin - healthy device` (**Access controls** > **Policies** > **Add a policy**, Allow, 12 hours). Don't add posture to `Lab admin`: it also controls device enrollment, and a device can't report posture before it's enrolled.
2. **Include** your email. Add **Require** rules: **Gateway**, and **Device posture** > `Firewall-On`.
3. Save, then on `Lab web app` and `Lab SSH` (**Applications** > the app > **Configure** > **Policies**), select the new policy and remove `Lab admin`. Re-authenticate from the client afterwards.

### 6c. Require them in Gateway

Edit `NET-Allow-Lab-Admins` and add **Passed Device Posture Checks** in `Firewall-On`. Now the network path to the lab also closes if the firewall goes off.

**Check:** turn off the laptop's firewall, wait a few minutes for the next posture poll, then retry `curl http://192.168.1.103:8080`. It should fail, and **Insights** > **Logs** shows the block. Turn the firewall back on and it works again.

## Testing procedures

Run these after Step 6, in order. Pick a result in the last column as you go. Test from a network that isn't your home LAN (a phone hotspot works). Otherwise your laptop can reach `192.168.1.103` directly and skip Cloudflare entirely.

| ID | Test | How | Expected | Where to check | Result |
| --- | --- | --- | --- | --- | --- |
| ZT-01 | Tunnel is up | `sudo systemctl status cloudflared` on the VM | active (running); tunnel Healthy | **Networking** > **Tunnels** | Pass |
| ZT-02 | No inbound ports exposed | From the hotspot, `nmap -Pn -p 22,8080 <your home public IP>` | Both ports filtered or closed | nmap output | Pass |
| ZT-03 | Allowed user reaches the lab | Client connected, `curl http://192.168.1.103:8080` | Lab page returned | **Logs** > **Network**: Allow, `NET-Allow-Lab-Admins` | Pass |
| ZT-04 | Client off means no lab | Disconnect the client, repeat ZT-03 | Connection times out | No new Network log entry; works on home Wi-Fi only after Step 2e | Pass |
| ZT-05 | Wrong user is blocked | Allow your spare email in device enrollment permissions only (not in `Lab admin`), re-enroll the client with it, repeat ZT-03 | Connection blocked | **Logs** > **Network**: Block, `NET-Block-Lab-Default` | Pass |
| ZT-06 | Access login works | Private window, open `app.yourlab.com` or the Worker URL | Login page, PIN email, then the app | **Logs** > **Access**: Allowed | Pass |
| ZT-07 | Unlisted email refused | Sign in with the spare email | No PIN email arrives (the page still says one was sent); a made-up code shows "That account does not have access" | **Logs** > **Access**: Blocked | Pass |
| ZT-08 | DNS threat blocked | Browse to `malware.testcategory.com` | Gateway block page | **Logs** > **DNS**: Blocked | Pass |
| ZT-09 | TLS inspection active | Open any HTTPS site, view its certificate | Issued by your Cloudflare Gateway CA | **Logs** > **HTTP** shows full URLs | Pass |
| ZT-10 | Upload to file sharing blocked | Upload a test file to a file-sharing site | Upload blocked | **Logs** > **HTTP**: Block, `HTTP-Block-Uploads-FileSharing` | Pass |
| ZT-11 | Unhealthy device refused | Turn off the laptop firewall, wait for the next posture poll, repeat ZT-03 | Blocked; works again once the firewall is back on | **Logs** > **Network** and **Posture logs** | Pass |
| ZT-12 | App doesn't trust requests that skip Access | Tests ACC-03 to ACC-05 in the `sase-lab-test` README | 403 from the Worker | D1 table `access_events`, `decision = 'deny'` | Pass |

For each test, take a screenshot of the log entry. Those screenshots are your evidence if you write this lab up for a portfolio or interview.

## Results and findings

All 12 tests passed by 8 December 2026. The lab is reachable only through Cloudflare, access depends on identity and device health at both the network and app layers, threats and file-sharing uploads are blocked with TLS inspection on, and the test app validates the Access token itself and logs every decision.

### Findings log

Everything notable from the build, newest first. "Open" items are recommendations not yet applied.

| Date | Finding | Impact | Fix or status |
| --- | --- | --- | --- |
| 11 Dec | The bridged VM's network (192.168.1.0/24) is a cafe's public Wi-Fi, not a home LAN. Its address comes from the cafe's router, which we can't configure | Lab sat on an untrusted network: before Step 2e, other patrons could reach SSH and the app directly. The IP can change at any time, breaking the tunnel route, Access apps, Gateway policies and split tunnels | Mitigated by ufw (Step 2e). Open: move the VM off the bridged adapter to VirtualBox NAT so its address is fixed and private, then re-point routes and policies |
| 11 Dec | Lab admin policy has only 1 rule (the email Include). The device posture Require rules from Step 6b were never added | Posture is enforced only by the Gateway network policy, not by Access. ZT-11 passed on the Gateway layer alone | Fixed 11 Dec: new policy `Lab admin - healthy device` (email Include + Require Gateway and `Firewall-On`, 12h) now protects Lab web app and Lab SSH. Lab admin stays on device enrollment and the Worker. Re-tested: lab page loads with the firewall on |
| 8 Dec | Worker's Access login page served from `<random-name>.cloudflareaccess.com`, not the team domain `<team-name>` | Unexplained, not documented by Cloudflare | Token issuer check confirmed tokens come from `<team-name>`. Observation, no risk found |
| 8 Dec | The "Cloudflare" login method is offered on the Worker's login page alongside one-time PIN | Unused login method = unnecessary exposure | Fixed 11 Dec: only One-time PIN allowed; login page now shows just the email box |
| 8 Dec | Worker token lasts 12 hours, but the `Lab admin` policy says 8 hours | Inconsistent session lengths | 11 Dec: app session set to 12 hours (8 not offered) and verified in a new token. Lab admin policy also set to 12 hours. Fixed |
| 8 Dec | Unlisted email got no PIN, though the page said one was sent | By design: prevents account enumeration | ZT-07 evidence: login page, empty inbox, D1 query |
| 8 Dec | AUD tag pasted inside the placeholder's `< >`, so the Worker rejected valid tokens (`invalid_jwt`) | Legitimate user denied | Removed the brackets and redeployed |
| 8 Dec | Unknown request from Cloudflare's Seattle location hit the new Worker 3 minutes after deployment | Public hostnames are found by scanners within minutes | Denied (`missing_jwt`). Shows why the app must validate the token itself |
| 8 Dec | Account-wide Workers Access setting covers preview URLs only, not the `workers.dev` address | Worker was public until Access was turned on for it | Turned on Access for the Worker's own `workers.dev` route |
| 8 Dec | TLS inspection breaks tools with their own trust store: Windows `curl.exe` (revocation check) and Node.js/npm | Tool errors after inspection is on | `curl.exe --ssl-no-revoke`; `NODE_EXTRA_CA_CERTS` pointed at the Gateway certificate |
| 8 Dec | npm held back install scripts for `esbuild` and `workerd` until approved | Supply-chain control working | Reviewed and approved both |
| 7 Dec | VM had no address while the laptop was on a different public Wi-Fi: the bridged VM couldn't get `192.168.1.103` there, so tests that day hit nothing | Lab silently offline | Back on the cafe Wi-Fi it got `192.168.1.103` again. Root cause: bridged mode ties the lab to whichever network the laptop joins; see the 11 Dec network finding |
| 7 Dec | Log viewer kept an old fixed time window, hiding new entries | False "no log" results | Use the relative presets (Last 30 minutes) |
| 6 Dec | `Firewall-On` posture check reported failures twice while the firewall was on (6:38 and 7:03 PM) | Could lock out a healthy user | Closed 11 Dec: no failures in the 5 days since; all three fell inside the test window, before the firewall was confirmed back on at 7:12 PM |
| 5 Dec | Something on the laptop tried DNS over HTTPS to Quad9; Gateway blocked it | DNS that skips Gateway would skip DNS policies | Blocked, as intended |
| 5 Dec | WeTransfer upload went to `bsp-proxy.wetransfer.net`; File Sharing category still caught it | Upload host differs from the site | Blocked by `HTTP-Block-Uploads-FileSharing` |
| 5 Dec | Flat network: with the client off, the laptop reached the VM directly at home | Bypass of all Zero Trust controls | Fixed with the VM firewall (Step 2e). ZT-04 then passed at home |
| 5 Dec | Apps on ports other than 80 returned "Empty reply" until the client re-authenticated | Looks like an outage | Re-authenticate from the client; allow its notifications |
| 5 Dec | Gateway proxy setting saved but not applied: no logs, help page said client not detected | No filtering or logging | Toggled the proxy off and on, reconnected the client |
| 4 Dec | Tunnel token pasted into a chat | Anyone with it could join the tunnel | Rotated the token, reinstalled the service, cleared shell history |
| 2 Dec | VM is bridged onto the home LAN at `192.168.1.103`, not an isolated lab subnet | Lab shares the home network | Routes and policies scoped to the single address (`/32`) |

### Evidence collected

- Network log: `NET-Allow-Lab-Admins` allow (ZT-03), `NET-Block-Lab-Default` blocks for the spare user (ZT-05) and the firewall-off laptop (ZT-11)
- DNS log: `malware.testcategory.com` blocked (ZT-08); HTTP log: WeTransfer upload blocked (ZT-10)
- Posture log: `Firewall-On` failure at 6:43 PM on 6 December (ZT-11)
- Certificate issued by Gateway CA (ZT-09); port check showing 22 and 8080 closed (ZT-02)
- D1 `access_events`: `missing_jwt` and `invalid_jwt` denials, allows with the main email, no spare-email rows (ZT-06, ZT-07, ZT-12)

## Troubleshooting and next steps

Most lab problems come from four places: split tunnels, overlapping IP ranges, policy order, or the tunnel itself.

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Client connected, but `curl 192.168.1.103` times out and there's no Network log | Lab range still excluded from the client | Re-check Step 4b: `192.168.0.0/16` deleted, lab subnet not re-added |
| Works at home, fails on hotspot (or the reverse) | Home LAN uses the same range as the lab | Move the lab to a range your home router doesn't use |
| Tunnel shows Down or Degraded | VM can't reach Cloudflare on port 7844, or the service stopped | `sudo systemctl restart cloudflared`, `sudo journalctl -u cloudflared -n 50` |
| Allowed user gets blocked | Block policy sits above the Allow policy | **Firewall policies**: drag the Allow above the Block |
| `git`, `pip` or Docker fail with certificate errors | Tool doesn't trust the Gateway CA | Add its domains to a Do Not Inspect policy |
| DNS block page never appears | Browser uses its own secure DNS | Turn off Chrome's **Use secure DNS** |
| Posture check never passes | Check settings don't match the laptop, or polling hasn't run | Look at the device's **Posture checks** tab and **Posture logs** |

Two problems hit during the real build (5 December 2026), with their fixes:

- **Client Connected, route on `CloudflareWARP`, but no Network log and the help page says to install the client:** the Gateway proxy setting hadn't applied. Turn **Allow Secure Web Gateway to proxy traffic** off and on again, save, then run `warp-cli disconnect` and `warp-cli connect`.
- **TCP connects but curl gets "Empty reply from server":** no Access session yet for a non-port-80 app. Re-authenticate from the client, as in Step 4.

For the full list of private network checks, see Cloudflare's [private network troubleshooting guide](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/troubleshoot-tunnels/private-networks/).

### Next phases

- **SSO:** add GitHub or Google as an identity provider and require it for SSH.
- **Private DNS:** give the lab hostnames (`app.lab.internal`) instead of IPs, with a resolver policy.
- **SIEM:** send lab events to your Splunk or Wazuh instance and build detections on denied requests.
- **GRC write-up:** map each control here to NIST SP 800-207 (Zero Trust Architecture) and record evidence from the tests above.

## Sources

All steps were checked against Cloudflare's documentation on 2 December 2026. Dashboard labels change often, so if a menu name differs, search the linked page.

- [Create a Zero Trust organization](https://developers.cloudflare.com/cloudflare-one/setup/)
- [Create a tunnel (dashboard)](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/)
- [Connect an IP/CIDR](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/cloudflared/connect-cidr/)
- [Secure a private IP or hostname](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/non-http/self-hosted-private-app/)
- [Publish a self-hosted application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
- [Cloudflare One Client manual deployment](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/deployment/manual-deployment/)
- [DNS filtering setup](https://developers.cloudflare.com/cloudflare-one/traffic-controls/get-started/dns/)
- [Network policies: common policies](https://developers.cloudflare.com/cloudflare-one/traffic-controls/network-policies/common-policies/)
- [TLS decryption](https://developers.cloudflare.com/cloudflare-one/traffic-controls/http-policies/tls-decryption/)
- [Device posture checks](https://developers.cloudflare.com/cloudflare-one/reusable-components/posture-checks/)
- [Gateway activity logs](https://developers.cloudflare.com/cloudflare-one/insights/logs/dashboard-logs/gateway-logs/)
