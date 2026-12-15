<p align="center">
  <img src="icon.png" alt="Nethermind Logo" width="21%">
</p>

# Nethermind on StartOS

> Everything not listed in this document should behave the same as upstream
> Nethermind. If a feature, setting, or behavior is not mentioned here,
> the upstream documentation is accurate and fully applicable — see the
> Documentation section of `instructions.md` for links.

Packaging of the [Nethermind](https://github.com/NethermindEth/nethermind) Ethereum Mainnet execution client for StartOS, with RAM-aware memory profiles, shared-volume storage, a bridge-only Engine API for a separately installed consensus client, and two read-only Explorer actions.

---

## Table of Contents

- [Image and Container Runtime](#image-and-container-runtime)
- [Volume and Data Layout](#volume-and-data-layout)
- [File Models](#file-models)
- [Dependencies](#dependencies)
- [Network Access and Interfaces](#network-access-and-interfaces)
- [Installation and First-Run Flow](#installation-and-first-run-flow)
- [Actions](#actions)
- [Tasks](#tasks)
- [Health Checks](#health-checks)
- [Backups and Restore](#backups-and-restore)
- [Limitations and Differences](#limitations-and-differences)
- [Quick Reference for AI Consumers](#quick-reference-for-ai-consumers)

---

## Image and Container Runtime

The package runs the upstream `nethermind/nethermind` image unmodified, with the default entrypoint replaced by an explicit command line.

| What          | Value                                                                             |
| ------------- | --------------------------------------------------------------------------------- |
| Image source  | Upstream `nethermind/nethermind`, unmodified                                      |
| Architectures | `x86_64`, `aarch64` (no emulation)                                                |
| RAM floor     | 24 GiB host RAM (`hardwareRequirements.ram`); 32 GB is the recommended minimum    |
| Subcontainer  | `nethermind` — runs the `prepare-execution` oneshot, then the `nethermind` daemon |
| Shutdown      | 120 s `SIGTERM` timeout so RocksDB can flush                                      |

`prepare-execution` creates `/chain/nethermind` (and refuses to start if it is a symlink). The daemon is launched as `/nethermind/nethermind --config=mainnet --data-dir=/chain/nethermind` plus flags computed at every start from Settings:

- **Memory profile** (`shared` or `dedicated`) sets the `Db.*`, `Pruning.*`, `FlatDb.*`, `Blocks.PreWarming`, `Merge.CollectionsPerDecommit` and `TxPool.*` caches, and the .NET GC environment (`DOTNET_gcServer`, `DOTNET_GCDynamicAdaptationMode`, `DOTNET_GCHeapHardLimit`, `DOTNET_GCConserveMemory`) plus `MALLOC_ARENA_MAX`. Larger values apply when the service sees 48 GiB or more of RAM. A stored `dedicated` is budgeted as `shared` while the service sees less than 24 GiB of RAM. The computed budget is printed to the service log at every start.
- **`Sync.MaxProcessingThreads`** is capped at `cores - 1` on 4–7 cores and `cores - 2` on 8 or more.
- **History** maps to `History.Pruning` (`Rolling`, `UseAncientBarriers` at the Merge block, or `Disabled`).
- **Peer port and limit** set `Network.P2PPort`, `Network.DiscoveryPort` and `Network.MaxActivePeers`.

## Volume and Data Layout

Three package volumes plus an optional StartOS shared volume separate settings, the Engine API secret, and the chain database.

| Volume        | Mount point        | Purpose                                                               |
| ------------- | ------------------ | --------------------------------------------------------------------- |
| `config`      | not mounted        | `store.json` (settings, Engine API secret, and Wallet RPC token)      |
| `engine-auth` | `/run/engine-auth` | `jwt.hex` (mode `0644`), read-only here; mounted by consensus clients |
| `chain`       | `/chain`           | Chain database when the StartOS data drive is selected                |

When a granted read/write shared volume is selected in Settings it is mounted at `/chain` instead of `chain`. Settings lists volumes by name. A network shared volume, or one that is currently unavailable, is greyed out and cannot be newly selected: StartOS mounts a network share `soft`, so a few seconds without an answer from the file server return I/O errors to the database, and file ownership cannot be set on it. A network volume that is already the selected storage stays selectable, so other settings can still be saved; a selected volume that is unavailable also stays in the list, but a save is refused until it is available again. Chain data lives under `/chain/nethermind`. A missing, unavailable or read-only grant keeps the daemon from starting and raises the Settings task. Changing storage does not move existing data; the new location syncs from scratch.

## File Models

One package-owned JSON file holds every setting; Nethermind itself gets no configuration file.

- **`config/store.json`** — `storage`, `memoryProfile`, `history`, `executionPort`, `executionPeers`, `fullySynced`, `jwtSecret`, `walletRpcToken`. Defaults are merged in on every init; invalid values fall back to their defaults. The Settings action writes the first five and resets `fullySynced` when the storage selection changes; the sync health check sets `fullySynced` once the node first reaches the chain head; init generates `jwtSecret` and `walletRpcToken` once if empty (`jwtSecret` never changes afterwards; `walletRpcToken` can be rotated live without restarting Nethermind). A hand edit survives; changing startup settings restarts Nethermind, since the daemon is rebuilt from this file.
- **`engine-auth/jwt.hex`** — rewritten from `store.json`'s `jwtSecret` on every init. A hand edit is overwritten.
- **Command-line flags and environment variables** listed under Image and Container Runtime are re-asserted on every start; there is no way to add flags or environment variables of your own.

## Dependencies

None. Nethermind needs a separate Ethereum consensus client (such as Nimbus) to drive it through the Engine API, but declares no dependency so any compatible consensus package can pair with it.

## Network Access and Interfaces

Three bindings carry wallet RPC, the Engine API and peer traffic; Nethermind's own JSON-RPC and admin listeners stay on loopback.

| Interface         | Type  | Port                                     | Purpose                                                                                                                                                                   |
| ----------------- | ----- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wallet-rpc`      | `api` | 8545 (HTTP, StartOS TLS)                 | Path-token-authenticated JSON-RPC (`eth`, `net`, `web3`) proxied by `wallet-rpc-proxy` to Nethermind on loopback (`127.0.0.1:8548`, or `8549` when the peer port is 8548) |
| `engine-api`      | none  | 8551 (TCP)                               | Engine API for consensus clients over the StartOS bridge, JWT-authenticated with `jwt.hex`; bound but not exported                                                        |
| `execution-peers` | `p2p` | `executionPort` (TCP+UDP), default 30303 | devp2p and discovery                                                                                                                                                      |

The `wallet-rpc-proxy` daemon admits requests only through StartOS's HTTPS proxy with a valid path token (`/<token>`). It handles CORS preflight and forwards authorized JSON-RPC `POST` requests to Nethermind on loopback. It keeps an idle connection for 65 s, longer than the 60 s StartOS's proxy keeps its side, and tells clients 55 s (`Keep-Alive: timeout=55`) on a connection that stays open, so neither end reuses a connection the other has just closed. Node decides whether a connection stays open: a request that asks for `Connection: close` is closed after its response. A request refused with 401 or 403 also closes its connection, a connection that sends no request is dropped within 20 s, and at most 512 connections are open at once. The exported interface never contains the token; the user gets a credentialed URL from **Wallet RPC URL**. The admin RPC (`admin`, `txpool`) listens on `127.0.0.1:8546` (`8547` when the peer port is 8546); it is never bound or exported and serves only the health checks and Explorer actions. Changing the peer port in Settings releases the previous binding's external port reservation. The host keeps its domains, but public addresses must be enabled again on the new port.

## Installation and First-Run Flow

Nothing starts until Settings has been saved once.

On every init the package merges `store.json` defaults, generates the Engine API secret if absent, and writes `jwt.hex`. A fresh install leaves storage and the memory profile unset, so the critical Settings task (see [Tasks](#tasks)) holds the service until Settings is saved; the form preselects the memory profile recommended for the server's RAM. A consensus package such as Nimbus mounts `engine-auth` read-only and reaches `engine-api` over the bridge; it can be installed before or after Nethermind, but Nethermind does not sync until it is running.

## Actions

Four user-facing actions: Settings, Wallet RPC URL, and two read-only dashboards.

- **`configure`** (Settings) — run on first install and whenever storage, memory profile, history, peer port or peer limit needs to change. Writes `store.json`. Any change restarts Nethermind; saving unchanged values does nothing. Returns no result. Requires the StartOS data drive to have enough total space for the chosen history (750 GiB rolling, 1.3 TiB post-Merge, 1.8 TiB full), or that much free space when switching to it. Refuses an unavailable or read-only shared volume, a newly selected network shared volume, a peer port of 8545 or 8551, or Dedicated Node when the service sees less than 24 GiB of RAM. Switching to different storage means a fresh sync, and switching to more history may. Safe to repeat.
- **`wallet-rpc`** (Wallet RPC URL) — run to connect a wallet: returns the masked, copyable, QR-enabled tokenized URL (`https://<host>:<port>/<token>`) for each enabled HTTPS address on Wallet RPC; plaintext addresses are not offered. With **Generate a new token** on, it replaces the 256-bit token in `store.json`; the proxy takes it up live without restarting Nethermind. Without it, changes nothing unless no token is stored. If no HTTPS address is enabled, it returns instructions instead of a credential.
- **`connected-peers`** (Connected Peers) — run to see who the node is peering with: client diversity, inbound/outbound counts, snap-capable peers, a per-peer table (client, OS/arch, direction, protocol, endpoint) and the node's enode. Reads loopback `admin_peers` and `admin_nodeInfo` only; changes nothing, returns in about a second, safe to repeat. Fails with a message while the admin RPC is not up yet.
- **`ethereum-pulse`** (Ethereum Pulse) — run for a snapshot of the chain as this node sees it: head, safe and finalized blocks, base/priority/blob fees with 20-block sparklines, EIP-1559 burn, throughput and block builders over the last 16 blocks, local mempool depth, and a scorecard of blocks and transactions this process has validated since it started. Reads loopback JSON-RPC (`eth_*` and `txpool_status`); makes about two dozen local RPC calls, changes nothing, safe to repeat. Shows a message instead while the node has no head block. The scorecard resets on every restart.

## Tasks

One critical task holds the service until it has somewhere to write and a memory profile.

- **`configure`** (`critical`) — raised by init whenever the selected storage is unset, unavailable, revoked or read-only, or no memory profile is chosen. Saving Settings with a usable storage target and a profile clears it. It returns on its own if the selected shared volume later becomes unavailable or its grant is revoked or made read-only.

## Health Checks

Six checks: Engine API readiness, Wallet RPC proxy readiness, sync, peer reachability, peer count and disk space.

- **`nethermind`** (Engine API) — checks that port 8551 has a listening socket, 120 s grace period. A failure past the grace period means the daemon did not come up: check the service log for a crash or an out-of-memory kill, and that the storage target is mounted read/write.
- **`wallet-rpc-proxy`** (Wallet RPC) — checks that port 8545 has a listening socket, after `nethermind` is ready. Confirms the path-token-authenticated Wallet RPC proxy is listening.
- **`execution-sync`** (Execution Sync) — `eth_syncing`, `eth_getBlockByNumber` and the sync-progress lines in Nethermind's log. Reports snap-sync phase percentages (with an ETA after two minutes of steady progress, except while healing; Nethermind rounds its percentages, so a phase reads 100.0% only when its block counts reach the target and 99.9% until then), block catch-up, state-node progress, and once caught up the head block, its age and the last block's processing time. "Waiting for consensus" means Nethermind is healthy but no consensus client is driving it, or the consensus client is still syncing: check the consensus package. One failed poll reports "busy"; two in a row report failure, usually a crashed or overloaded daemon. A poll counts as good only when every call in it answered. Posts a notification the first time sync completes on the selected storage, and again after a restore from backup; a check still running for a storage that Settings has just replaced cannot record completion for the new one.
- **`peer-ports`** (Peer Network) — compares the assigned external port with the configured peer port, and the gateways publishing enabled public IPv4 and IPv6 addresses on `execution-peers` with the outbound gateway. It checks Nethermind's primary advertised IP (`admin_nodeInfo.ip`) when a matching gateway publishes an address of that family. Failure means StartOS assigned a different external port: set the external port on Peer Network to match. "Outbound only" is not a fault — no public IP is enabled for inbound peers. A gateway mismatch or a stale advertised IP waits for the user to finish switching gateways or to restart Nethermind once. Re-checks when the binding or outbound gateway changes. It does not probe reachability from outside.
- **`peers`** (Peers) — inbound and outbound counts from `admin_peers`. Zero peers reports loading; fewer than five is flagged as low but still succeeds. Two consecutive admin RPC failures report failure.
- **`storage`** (Disk Space) — free space on `/chain` every 5 minutes (`statfs` on the data drive, `df` for a shared volume). Below 250 GiB free it warns that state pruning needs that headroom; below 50 GiB it fails and posts one notification when entering that state. A failed reading keeps the last result until it is 15 minutes old. If no reading has succeeded, the check fails 15 minutes after the first failed reading.

## Backups and Restore

Backups copy the `config` volume wholesale (`ofVolumes`) and nothing else.

Restoring `store.json` restores the Wallet RPC token. `engine-auth` is excluded because init rewrites `jwt.hex` from the restored `store.json`, so the consensus client keeps authenticating with the same secret. The `chain` volume is excluded: a restored node resyncs from scratch, and init resets `fullySynced` on a restore so the sync-complete notification is sent again. Shared volumes are backed up and restored by StartOS separately; after restoring one, grant Nethermind read/write access again and select it in Settings.

## Limitations and Differences

1. Ethereum Mainnet only; no testnets.
2. No validator client or key management.
3. No archive-state mode; history retention is limited to the three Settings options.
4. Wallet RPC authenticates requests via a secret URL path token (`/<token>`) rather than HTTP Basic auth (which browser-extension wallets reject) and exposes only `eth`, `net` and `web3`; `admin`, `txpool` and `debug` are not reachable from outside the container.
5. Arbitrary Nethermind flags and configuration files are not supported.
6. `Network.P2PPort` and `Network.DiscoveryPort` must match the external port assigned to Peer Network, because Nethermind advertises its listening port.
7. No bandwidth limit.
8. A network shared volume cannot be newly selected for chain data.

---

## Quick Reference for AI Consumers

```yaml
package_id: nethermind
image: nethermind/nethermind
architectures: [x86_64, aarch64]
subcontainers: [nethermind]
volumes:
  config: (not mounted)
  engine-auth: /run/engine-auth
  chain: /chain
file_models:
  - config/store.json
startos_managed_env_vars:
  - DOTNET_gcServer
  - DOTNET_GCDynamicAdaptationMode
  - DOTNET_GCHeapHardLimit
  - DOTNET_GCConserveMemory
  - MALLOC_ARENA_MAX
dependencies: none
interfaces:
  wallet-rpc: { type: api, port: 8545 }
  execution-peers: { type: p2p, port: 30303 }
actions:
  - configure
  - wallet-rpc
  - connected-peers
  - ethereum-pulse
tasks:
  - { action: configure, severity: critical }
health_checks:
  - nethermind
  - wallet-rpc-proxy
  - execution-sync
  - peer-ports
  - peers
  - storage
```
