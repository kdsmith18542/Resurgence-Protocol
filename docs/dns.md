# DNS and hostnames

How the Resurgence stack is addressed once it is consolidated on the multiproject server.

**Target host:** SSH alias `hashhard-dedi`, `40.160.34.83` (`ubuntu`). This replaces the older
standalone VPS (`grindsquad`, `198.71.49.148`). Resurgence, BaaLS and ChronoNode share this host.

Nothing here is applied automatically — it is the record of what the zone should contain, so a
rebuild or a move does not have to be reverse-engineered from a running box.

## Status: created (2026-12-13)

All nine names below are live and resolve to `40.160.34.83` on the authoritative nameservers
(`dns1/dns2.registrar-servers.com`, Namecheap). Verified by querying those servers directly.
`api` and `app` were added too, so the optional aliases are available.

If a name looks unresolvable from a workstation, check the authoritative server before assuming a
mistake — the earlier caveat about propagation applies, and a local resolver can hold a negative
answer:

```bash
dig +short subgraph.resurge.cc @dns1.registrar-servers.com
```

## A records

TTL 300 while migrating, 3600 once stable. All point at the same host for now; the reverse proxy
routes by hostname.

| Name | Type | Value | Serves | Proxy upstream |
| --- | --- | --- | --- | --- |
| `resurge.cc` | A | `40.160.34.83` | apex dApp (Next.js static export) | `/var/www/resurge.cc/` |
| `www.resurge.cc` | A | `40.160.34.83` | redirect to the apex | 301 |
| `subgraph.resurge.cc` | A | `40.160.34.83` | Graph Node query API | `localhost:8000` |
| `chrono.resurge.cc` | A | `40.160.34.83` | ChronoNode API (proofs) | ChronoNode listener |
| `baals.resurge.cc` | A | `40.160.34.83` | BaaLS API (attestations) | `localhost:18080` |
| `wallet.resurge.cc` | A | `40.160.34.83` | resurge-wallet, if published separately | static directory |
| `status.resurge.cc` | A | `40.160.34.83` | uptime page (optional) | static directory |

Convenience aliases, if wanted: `api.resurge.cc` beside `baals.resurge.cc`, and `app.resurge.cc`
if the apex should stay a landing page.

## Deliberately not public

- Graph Node **admin** (`8020`) and **IPFS** (`5002`). These stay reachable only over an SSH
  tunnel; a DNS name would be an invitation.
- `baalsd` P2P/RPC listeners.
- Any Grafana/Prometheus instance: if one is exposed it belongs behind authentication or an IP
  allowlist at the proxy, not behind an unguessable name.

## TLS notes

- With one record per service, Caddy gets certificates over plain HTTP-01 and no extra DNS work
  is needed.
- A `*.resurge.cc` wildcard replaces the service records, but then every mistyped name resolves to
  the box **and** the certificate needs the DNS-01 challenge, i.e. a `_acme-challenge` TXT record
  and an API credential for the DNS provider in Caddy. Individual records are simpler and safer
  for a handful of hosts.
- `resurge.cc` is an apex name, so it must be an `A` record (or `ALIAS`/`ANAME` if the provider
  supports it) — a `CNAME` at the apex is invalid.

## Migration from `baals.network`

The frontend currently lives at `resurge.baals.network`, the subgraph at
`subgraph.baals.network`, and ChronoNode at `chrono.baals.network`. Keep those names resolving to
the same host and redirect them to the new ones rather than deleting them: the running frontend
build and the SP1 verifier configuration reference them, and a dead hostname breaks a published
site that users already have open.

## Verification

```bash
dig +short resurge.cc subgraph.resurge.cc chrono.resurge.cc baals.resurge.cc
curl -sI https://resurge.cc | head -1
curl -s https://subgraph.resurge.cc/ -H 'content-type: application/json' \
  -d '{"query":"{ _meta { block { number } } }"}'
```

A DNS change is not live until the record's TTL from before the change has expired; check the old
address as well as the new one.
