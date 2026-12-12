# SASE Lab: GRC Control Assessment

Dec 11, 2026 · Adam Pedro

## Purpose, scope and method

The lab meets its zero trust design goals: all 12 control tests passed, 21 findings were logged, and one remains open (the VM's network placement) with a host firewall as interim mitigation. This assessment shows how each control maps to NIST guidance and what evidence proves it works.

**System assessed:** a hybrid SASE lab built on Cloudflare Zero Trust (free plan), team `<team-name>`. It protects one Ubuntu VM (web app on 8080, SSH on 22) and one Cloudflare Worker (`sase-lab-test`), used from one Windows laptop.

**Frameworks:**

- NIST SP 800-207, *Zero Trust Architecture* (Aug 2020): the design tenets.
- NIST SP 800-53 Rev. 5: security controls in the AC, IA, SC, AU, CM and SI families.

**Method:** controls were configured, then tested with 12 scripted tests (ZT-01 to ZT-12) between 4 and 11 December 2026. Evidence is Cloudflare log entries (Access, Gateway DNS/Network/HTTP, posture), command output, and rows in the D1 database `sase-lab-events`. A configuration review on 11 December found two more gaps.

**Out of scope:** physical security, personnel controls, backups and contingency planning, and Cloudflare's own infrastructure (inherited from the provider).

**Full build details and raw results:** [SASE Lab: Cloudflare Zero Trust Setup](zero-trust-setup-guide.md).

## System description

The lab has three trust zones, and only the Cloudflare edge makes access decisions. The laptop and the VM both sit on untrusted public Wi-Fi.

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

The laptop's client sends all traffic to Gateway, which filters it and checks device posture. Access then checks identity and posture before the request rides the tunnel to the VM. The tunnel is outbound-only, so the VM exposes no ports to the internet, and its firewall refuses direct connections from the local network. The Worker is a separate resource protected by Access, and it validates the Access token itself.

| Component | Role (NIST SP 800-207) | Configuration |
| --- | --- | --- |
| Cloudflare One Client (Windows) | Client-side enforcement point; posture source | Gateway with DNS over HTTPS; split tunnel sends only `192.168.1.103` to Cloudflare |
| Gateway | Enforcement point; network-layer policy | 2 DNS, 2 network, 3 HTTP policies; TLS inspection on |
| Access | Policy engine and administrator | `Lab admin` and `Lab admin - healthy device` policies; one-time PIN login |
| Cloudflare Tunnel (`lab-tunnel-01`) | Resource-side enforcement point | `cloudflared` service on the VM; route `192.168.1.103/32` |
| Lab VM (Ubuntu, VirtualBox, bridged) | Protected resource | nginx on 8080, SSH on 22; `ufw` default deny |
| Worker `sase-lab-test` + D1 | Protected resource; audit log | Validates the Access token; logs each decision to `access_events` |

## Mapping to NIST SP 800-207 zero trust tenets

The lab fully meets 3 of the 7 tenets and partly meets 4. The gaps are single-factor login, no behavioral signals, no posture data from the VM itself, and logs not yet sent to a SIEM.

| # | Tenet (paraphrased) | How the lab implements it | Evidence | Status |
| --- | --- | --- | --- | --- |
| 1 | Every data source and service is a resource | Web app, SSH and the Worker are each a separate Access application with its own policy | Access app list; ZT-03, ZT-06 | Met |
| 2 | Communication is secured wherever it happens; network location grants no trust | Laptop traffic rides the encrypted client tunnel; the lab is reached only through Cloudflare Tunnel; the VM firewall refuses direct LAN connections | ZT-02, ZT-04; 5 Dec flat-network finding fixed | Met, with the open VM network item |
| 3 | Access is granted per session, least privilege | One named user per policy; 12-hour sessions; a separate app per service and port | ZT-05, ZT-07; 11 Dec session fix | Met |
| 4 | Dynamic policy uses identity, device state and other attributes | Identity plus device posture (firewall on, client connected) at both the network layer (Gateway) and the app layer (Access) | ZT-11; 11 Dec posture fix | Partly met: no behavioral or location signals |
| 5 | Asset integrity and posture are monitored; no asset is trusted by default | Firewall and OS-version checks on the laptop, polled continuously | Posture logs, 6 Dec | Partly met: the VM reports no posture |
| 6 | Authentication and authorization are dynamic and strictly enforced | Gateway re-checks every connection; the Worker validates the Access token on every request | ZT-11, ZT-12 | Partly met: one-time PIN by email is a single factor |
| 7 | The enterprise collects data to improve its posture | All DNS, Network and HTTP activity logged; Worker decisions in D1; findings log | Logs, D1 `access_events` | Partly met: no SIEM or alerting yet |

**Logical components.** In 800-207 terms, Cloudflare's Access and Gateway policy services act as the policy engine and policy administrator. The policy enforcement points are the Cloudflare One Client on the laptop (client side), Gateway and `cloudflared` on the VM (resource side), and the Worker's own token check.

Source: [NIST SP 800-207](https://nvlpubs.nist.gov/nistpubs/specialpublications/NIST.SP.800-207.pdf), section 2.1 (tenets) and section 3 (components).

## Mapping to NIST SP 800-53 Rev. 5 controls

24 controls are in scope: 19 implemented, 4 partially implemented, 1 planned. The biggest gap is IA-2(1): login uses a one-time PIN sent by email, which is a single factor.

| Control | Name | How the lab implements it | Evidence | Status |
| --- | --- | --- | --- | --- |
| AC-2 | Account Management | Authorized users are listed by email in Access policies; the spare test account is allowed only to enroll a device, not into the lab | ZT-05, ZT-07 | Implemented |
| AC-3 | Access Enforcement | Access policies on each app plus Gateway network Allow/Block policies | ZT-03, ZT-05 | Implemented |
| AC-4 | Information Flow Enforcement | Gateway blocks uploads (POST/PUT) to file-sharing sites; lab traffic allowed only for named users | ZT-10 | Implemented |
| AC-6 | Least Privilege | Routes and policies scoped to one IP (`/32`) and two ports; one admin user | Tunnel route, policies | Implemented |
| AC-12 | Session Termination | Access sessions expire after 12 hours | Token issued 00:52, expires 12:52 UTC (11 Dec) | Implemented |
| AC-17 | Remote Access | All remote access goes through the Cloudflare One Client and Cloudflare Tunnel; encrypted, logged, and enforced at managed points | ZT-03, ZT-04 | Implemented |
| AC-19 | Access Control for Mobile Devices | Device must pass posture (firewall on, client connected) to reach the lab apps | ZT-11 | Implemented |
| IA-2 | Identification and Authentication (Organizational Users) | Every user signs in through Access before any lab access | ZT-06, ZT-07 | Implemented |
| IA-2(1) | Multi-factor Authentication to Privileged Accounts | Not met: one-time PIN by email only | Login page shows email only | Planned |
| IA-3 | Device Identification and Authentication | Devices enroll with the client under a policy; Gateway posture check confirms the enrolled device | Device list; posture logs | Implemented |
| IA-5 | Authenticator Management | Tunnel token rotated after it was exposed in a chat (4 Dec) | Findings log | Implemented |
| IA-11 | Re-authentication | Users re-authenticate after the session ends or when a policy changes | 5 Dec "Empty reply" finding; 11 Dec re-test | Implemented |
| SC-7 | Boundary Protection | No inbound ports; outbound-only tunnel; VM firewall denies all incoming except from itself | ZT-02, ZT-04 | Partially implemented: VM sits on public Wi-Fi |
| SC-7(5) | Deny by Default, Allow by Exception | `NET-Block-Lab-Default` blocks the lab unless `NET-Allow-Lab-Admins` matches; `ufw` default deny | ZT-05 | Implemented |
| SC-8 | Transmission Confidentiality and Integrity | Client and tunnel traffic encrypted end to end to Cloudflare | Client and tunnel status | Implemented |
| SC-17 | Public Key Infrastructure Certificates | Gateway CA installed in the laptop's trust store for TLS inspection | ZT-09 | Implemented |
| SC-23 | Session Authenticity | Worker validates the Access token's signature (RS256), issuer and audience on every request | ZT-12; D1 `invalid_jwt` denials | Implemented |
| AU-2 | Event Logging | DNS, Network and HTTP activity set to log all | Log settings | Implemented |
| AU-3 | Content of Audit Records | Worker records time, user, decision, reason, IP, country, path and Ray ID | D1 `access_events` | Implemented |
| AU-6 | Audit Record Review, Analysis, and Reporting | Logs reviewed by hand during testing; no scheduled review or alerting | Findings log | Partially implemented |
| CM-7 | Least Functionality | Unused "Cloudflare" login method removed from the login page | 11 Dec login page | Implemented |
| SI-3 | Malicious Code Protection | DNS and HTTP policies block all security-risk categories | ZT-08 | Implemented |
| SI-4 | System Monitoring | Gateway and Access logs, posture logs; no SIEM correlation | Logs | Partially implemented |
| CA-5 | Plan of Action and Milestones | Open items tracked with owner and target date (below) | This document | Partially implemented: first version |

Source: [NIST SP 800-53 Rev. 5](https://csrc.nist.gov/publications/detail/sp/800-53/rev-5/final). Cloudflare's data-center security is inherited from the provider and not assessed here.

## Risk register

Eight residual risks remain after testing: one rated High (single-factor login), four Medium, three Low. Each is rated by likelihood × impact on a 1–3 scale (1–2 Low, 3–4 Medium, 6–9 High), listed open first, then fixed, then accepted.

| ID | Risk | Likelihood | Impact | Rating | Related controls | Treatment | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R-01 | A stolen email account gives full lab access, because login is a one-time PIN sent by email | 2 | 3 | 6 High | IA-2(1) | Mitigate: add an SSO provider with MFA and require it in the lab policies | Open |
| R-02 | Bridged VM joins whatever public Wi-Fi the laptop uses: exposed to other users and its IP changes, which breaks routing (7 Dec outage) | 2 | 2 | 4 Medium | SC-7 | Mitigate: move the VM to VirtualBox NAT. Interim: `ufw` default deny | Open, mitigated |
| R-03 | Attacks or misuse go unnoticed because logs are reviewed only by hand | 2 | 2 | 4 Medium | AU-6, SI-4 | Mitigate: forward logs to Splunk or Wazuh and alert on denials | Open |
| R-04 | The VM's own health (patches, malware) is unknown; only the laptop reports posture | 2 | 2 | 4 Medium | SI-4, CM-6 | Mitigate: confirm automatic updates; install a Wazuh agent | Open |
| R-05 | Configuration drifts from the documented design, as with the posture rules never added to Access | 1 | 2 | 2 Low | CA-2, CM-6 | Mitigate: compare settings against the guide after every change | Fixed 11 Dec; review ongoing |
| R-06 | A leaked tunnel token lets an attacker run a connector for the lab | 1 | 3 | 3 Medium | IA-5 | Mitigate: token rotated 4 Dec; never paste secrets into chats or notes | Fixed 4 Dec |
| R-07 | Users weaken TLS checks (`--ssl-no-revoke`) to work around inspection errors | 2 | 1 | 2 Low | SC-17 | Accept for the lab; in production, fix revocation reachability | Accepted |
| R-08 | One admin account and no break-glass account: losing it locks out administration | 1 | 2 | 2 Low | AC-2 | Accept for the lab; the Cloudflare account owner login remains | Accepted |

R-06 is rated Medium by score but closed. It stays on the register because the impact is high if it recurs.

## Plan of action and milestones (POA&M)

Four open risks need work. The VM move to NAT comes first, because it was agreed for the next lab session and later fixes depend on a stable VM address. Owner for all items: Adam Pedro. Target dates are still to be set.

| POA&M | Weakness | Risk | Milestones | Target | Done when |
| --- | --- | --- | --- | --- | --- |
| P-01 | VM bridged onto public Wi-Fi | R-02 | 1. Switch adapter to NAT 2. Update tunnel route, Access apps, Gateway policies, split tunnels, `ufw` 3. Re-run ZT-01 to ZT-05 | Next lab session | Lab works from any Wi-Fi with the same VM address |
| P-02 | Single-factor login | R-01 | 1. Add GitHub or Google as an identity provider with MFA on the account 2. Require that login method in `Lab admin - healthy device` 3. Test with a one-time PIN login (should be refused) | To set | Lab apps refuse one-time PIN logins |
| P-03 | No SIEM or alerting | R-03 | 1. Export Gateway and Access logs, plus D1 rows 2. Ingest into Splunk or Wazuh 3. Alert on repeated denials and posture failures | To set | An alert fires during a re-run of ZT-05 |
| P-04 | VM health unknown | R-04 | 1. Confirm automatic security updates 2. Install a Wazuh agent on the VM | To set | VM appears healthy in Wazuh |

## Interview summary

I designed, built and assessed a zero trust lab on Cloudflare One. Then I mapped it to NIST SP 800-207 and 24 NIST SP 800-53 controls.

- **Tested, not assumed:** 12 control tests, each with log evidence, all passing.
- **Found my own gaps:** a configuration review caught a documented control that was never applied (device posture in Access) and a wrong network assumption (the VM was on public Wi-Fi, not a home LAN).
- **Managed risk:** 21 findings logged; 8 residual risks rated, treated or accepted; 4 POA&M items with milestones.
- **Defense in depth:** device posture is enforced at both the network layer and the app layer, and the app validates the access token itself.

## Sources

- [NIST SP 800-207, Zero Trust Architecture](https://nvlpubs.nist.gov/nistpubs/specialpublications/NIST.SP.800-207.pdf) (August 2020)
- [NIST SP 800-53 Rev. 5, Security and Privacy Controls](https://csrc.nist.gov/publications/detail/sp/800-53/rev-5/final)
- [SASE Lab: Cloudflare Zero Trust Setup](zero-trust-setup-guide.md): build steps, test table and findings log
