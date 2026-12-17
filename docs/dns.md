# DNS and hostnames

How the Resurgence stack is addressed once it is consolidated on the multiproject server.

**Target host:** SSH alias `hashhard-dedi`, `40.160.34.83` (`ubuntu`). This replaces the older
standalone VPS (`grindsquad`, `198.71.49.148`). Resurgence, BaaLS and ChronoNode share this host.

Nothing here is applied automatically — it is the record of what the zone should contain, so a
rebuild or a move does not have to be reverse-engineered from a running box.

## Status: created (2026-12-13)

All nine names below resolve to `40.160.34.83` on the authoritative nameservers
(`dns1/dns2.registrar-servers.com`, Namecheap). Five have a live upstream today; `wallet`,
`status`, `app` and `api` are DNS-only (no Caddy site/upstream deployed). Verified by querying
those servers directly.

If a name looks unresolvable from a workstation, check the authoritative server before assuming a
mistake — the earlier caveat about propagation applies, and a local resolver can hold a negative
answer:

```bash
dig +short subgraph.resurge.cc @dns1.registrar-servers.com
```

## A records

TTL 300 while migrating, 3600 once stable. All point at the same host for now; the reverse proxy
routes by hostname.

| Name | Type | Value | Serves | Proxy upstream / root | Live? |
| --- | --- | --- | --- | --- | --- |
| `resurge.cc` | A | `40.160.34.83` | apex dApp (Next.js static export) | `/var/www/resurge/` (same root as `resurge.baals.network`) | **Yes** |
| `www.resurge.cc` | A | `40.160.34.83` | 301 to the apex, so HSTS and cookies stay on one origin | redirect | **Yes** |
| `chrono.resurge.cc` | A | `40.160.34.83` | ChronoNode API (Resurgence Bitcoin chain) | `127.0.0.1:18102` (`chrononode-resurge-api.service`; `chrono.baals.network` still proxies legacy `chrononode-api.service` on `18100`) | **Yes** |
| `baals.resurge.cc` | A | `40.160.34.83` | BaaLS API (attestations) | `127.0.0.1:18080` (`baalsd.service`) | **Yes** |
| `subgraph.resurge.cc` | A | `40.160.34.83` | Graph Node query API | `127.0.0.1:8000` (`graph-node` Docker, host network) | **Yes** |
| `wallet.resurge.cc` | A | `40.160.34.83` | resurge-wallet, if published separately | no directory deployed | No — DNS only |
| `status.resurge.cc` | A | `40.160.34.83` | uptime page (optional) | no directory deployed | No — DNS only |
| `app.resurge.cc` | A | `40.160.34.83` | alias for the apex | not declared | No — DNS only |
| `api.resurge.cc` | A | `40.160.34.83` | alias for `baals` | not declared | No — DNS only |

Only names with a working upstream are declared in Caddy. A name that resolves but has no site
block makes Caddy answer the TLS handshake with an `internal error` alert (it has no certificate
for it), which is what every `resurge.cc` host did until the site file below was added — DNS alone
does not make a name serve.

The server is shared, so Resurgence lives in **one** file, `/etc/caddy/sites/resurge.cc.caddy`,
picked up by the `import sites/*.caddy` line in `/etc/caddy/Caddyfile`. Never edit another
project's snippet; add a file and `systemctl reload caddy` (SIGUSR1, so live connections for the
other sites are preserved). Verified after the reload on 2026-12-13 that `baals.network`,
`grindsquad.online`, `hashhard.cc`, `luckylode.cc` and `mortalwarcraft.cc` still answer 200.

Convenience aliases, if wanted: `api.resurge.cc` beside `baals.resurge.cc`, and `app.resurge.cc`
if the apex should stay a landing page.

## Graph Node on the host (2026-12-13)

The indexer is a Docker container (`graphprotocol/graph-node:v0.35.0`, host network) using the
host's PostgreSQL cluster, **not** the `graph-postgres` container: the container has no host port,
so graph-node's `127.0.0.1:5432` is the system cluster. The host `graph` database was empty and the
old `graph-node` container had been failing with `relation "deployment_schemas" does not exist`.
It was replaced with a fresh database:

```bash
# The graph-node schema check requires the C locale, not the cluster's C.UTF-8.
sudo -u postgres psql -c "CREATE DATABASE graphnew OWNER graph TEMPLATE template0 LC_COLLATE 'C' LC_CTYPE 'C';"
# graph-node v0.35 runs migrations on start and served:
#   http://127.0.0.1:8000/subgraphs/name/resurgence-protocol
```

The container is `graph-node` with `--restart unless-stopped`, image `graphprotocol/graph-node:v0.35.0`,
`postgres_db=graphnew`, and the Arbitrum Sepolia RPC. Caddy proxies `subgraph.resurge.cc` to
`127.0.0.1:8000`; the admin/index/metrics ports (`8020`, `8030`, `8040`) are not in the UFW allow
list and must stay tunnel-only. Graph Node 0.45 was tried first and could not initialise the empty
database; 0.35 migrated cleanly and is the version to keep until an upgrade is rehearsed.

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

The canonical frontend is now `resurge.cc` and the canonical subgraph is
`subgraph.resurge.cc`; `resurge.baals.network`, `subgraph.baals.network` and `chrono.baals.network`
remain as aliases. Keep them resolving to the same host and redirect them rather than deleting them:
an older published build may still reference them, and a dead hostname breaks a site that users
already have open.

## Verification

```bash
dig +short resurge.cc subgraph.resurge.cc chrono.resurge.cc baals.resurge.cc
curl -sI https://resurge.cc | head -1
curl -s https://subgraph.resurge.cc/ -H 'content-type: application/json' \
  -d '{"query":"{ _meta { block { number } } }"}'
```

A DNS change is not live until the record's TTL from before the change has expired; check the old
address as well as the new one.
