# Zero Trust / SASE Lab on Cloudflare One

A hands-on zero trust lab built on Cloudflare One (free plan): a private web app and SSH server reachable only through identity- and device-checked access, with DNS, network and HTTP filtering, and a GRC assessment mapping every control to **NIST SP 800-207** and **NIST SP 800-53 Rev. 5**.

**Results:** 12 of 12 control tests passed · 24 NIST SP 800-53 controls mapped (19 implemented, 4 partial, 1 planned) · 21 findings logged · 8 residual risks rated · 4-item POA&M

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

## What's in this repo

| Path | What it is |
| --- | --- |
| [`docs/grc-assessment.md`](docs/grc-assessment.md) | Control assessment: NIST SP 800-207 tenet mapping, NIST SP 800-53 control mapping with evidence, risk register, POA&M |
| [`docs/zero-trust-setup-guide.md`](docs/zero-trust-setup-guide.md) | Step-by-step build guide, test procedures (ZT-01 to ZT-12), results and the full findings log |
| [`worker/`](worker/) | Cloudflare Worker that validates the Access JWT itself (signature, issuer, audience) and logs every allow/deny decision to a D1 database |

## What I built

- **Cloudflare Tunnel:** outbound-only connector on an Ubuntu VM. No inbound ports open.
- **Access:** private applications for the web app (port 8080) and SSH (port 22), with one-time PIN login and a policy that requires a healthy device.
- **Cloudflare One Client:** device enrollment and a split tunnel that sends only the lab address through Cloudflare.
- **Gateway:** DNS and HTTP blocking of security-risk categories, a default-deny network policy for the lab, TLS inspection, and a block on uploads to file-sharing sites.
- **Device posture:** firewall and OS-version checks, enforced at both the network layer (Gateway) and the application layer (Access).
- **Host firewall:** `ufw` default deny on the VM, which closed a flat-network bypass found during testing.
- **Application-layer verification:** a Worker that trusts no request without a valid Access token and writes an audit log to D1.

## What testing found

Testing and a configuration review surfaced issues the design didn't predict. Each one is logged with its impact and fix:

- With the client off, the laptop could reach the VM directly on the local network, bypassing every control. Fixed with a host firewall.
- A documented control (device posture in Access) was never applied. Posture was enforced by Gateway alone until a separate Access policy was added.
- The VM was bridged onto public Wi-Fi, not a home LAN. Mitigated by the host firewall; the planned fix is moving it to NAT.
- An unknown request hit the new Worker within 3 minutes of deployment. It was denied because the app validates the token itself.

## Skills demonstrated

Zero trust architecture · SASE / SSE · identity-aware access · device posture · secure web gateway and DNS filtering · TLS inspection · NIST SP 800-207 · NIST SP 800-53 control mapping · risk assessment · POA&M · audit logging · JWT validation · Linux hardening

## Notes

- Account IDs, database IDs, the team name, the Worker subdomain and email addresses are replaced with placeholders such as `<team-name>`.
- Lab built and assessed in December 2026.

**Author:** Adam Pedro, CompTIA Security+
