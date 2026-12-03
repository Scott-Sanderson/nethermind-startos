# Nethermind

## Documentation

- [Nethermind documentation](https://docs.nethermind.io/) — upstream configuration, pruning, sync, and operations reference
- [ETH Docker documentation](https://ethdocker.com/) — Ethereum node operations and history retention guidance

## Hardware & memory expectations

Running an Ethereum Mainnet node (Nethermind plus a consensus client such as **Nimbus**) is one of the heaviest workloads you can run on StartOS, and StartOS servers typically run without swap — if total server RAM runs out, Linux will forcefully stop a service (OOM kill), which can interrupt sync.

- **Minimum hardware**: **32 GB RAM** and a fast **2 TB+ SSD** (16 GB devices are excluded because Ethereum execution + consensus + StartOS overhead leaves zero headroom on a no-swap server).
- **Preferred hardware**: **64 GB+ RAM** if you run Ethereum alongside Bitcoin, Electrs/Fulcrum, Mempool, and other heavy StartOS services.
- **Memory profiles**:
  - **Shared Server (Recommended on 32 GB+)**: ~8–11 GiB for Nethermind (~13–16 GiB combined with Nimbus) — balanced to leave room for other StartOS services.
  - **Minimal RAM**: ~6.5–8.5 GiB for Nethermind (~11.5–13.5 GiB combined with Nimbus) — for crowded 32 GB servers running several other services.
  - **Dedicated Ethereum Node**: ~15–18+ GiB for Nethermind (~20–24+ GiB combined with Nimbus) — for 64 GB+ servers or dedicated 32 GB Ethereum-only nodes.

## Getting set up

1. Open **Actions → Configuration → Settings** (a required setup task before first start). Review the RAM warning, choose where to store the blockchain (either the StartOS data drive or a granted read/write shared volume — Mainnet rolling expiry needs at least 750 GiB free, **2 TB+ SSD recommended** for chain growth and consensus), and choose your **Memory profile**. Changing storage later does not move existing data.
2. Choose your history retention policy, peer port, maximum peer count, and **Thermal protection** mode. **Rolling expiry** is the default and keeps roughly five months of blocks and receipts. **Post-Merge** (1.3 TiB+) and **Full** (1.8 TiB+) require substantially more space, and recovering expired history later may require a fresh sync.
3. Install and start a compatible Ethereum consensus client (such as **Nimbus**). Nethermind cannot sync on its own without a consensus client driving it.
4. Start Nethermind and monitor **Execution Sync**, **Peer Network**, **Peers**, **Temperature**, **System Resources**, **Log Health**, and **Disk Space**. Wait until both Nethermind and your consensus client report synced before relying on balances or sending transactions. Avoid restarting Nethermind while initial Snap Sync is in progress — while Nethermind 2.3+ can resume the Snap Sync range phase, restarting during trie healing still forces a restart from scratch.

## Temperature, thermal throttling, and system resources

Initial Ethereum syncing is CPU- and disk-intensive and can heat up compact servers. Nethermind monitors your hardware's CPU and NVMe temperatures alongside overall CPU, memory, and disk load:

- **Automatic (Recommended)**: automatically throttles Nethermind's CPU cores and disk I/O priority if your CPU (≥ 80°C) or NVMe drive (≥ 68°C) runs hot, stepping down further if temperatures climb higher and restoring full speed once the server cools down. Throttling happens live without restarting Nethermind or interrupting Snap Sync.
- **Low Heat / Quiet**: proactively limits Nethermind to half your CPU cores and reduced I/O priority at all times to keep fan noise and heat low, while still engaging heavier throttling if temperatures rise.
- **Monitoring Only**: displays temperatures and sends overheating alerts without throttling Nethermind.

Changing **Thermal protection** on its own in **Settings** applies immediately without restarting Nethermind. If you see persistent overheating warnings or critically low RAM, ensure your server has clear airflow, lower **Maximum execution peers** in **Settings**, or temporarily stop other heavy services during initial sync. You can run **Actions → Maintenance → System & Log Summary** at any time for a copyable snapshot of sensors, resource pressure, and recent log health.

## Peer connections and StartTunnel

Choose an execution peer port that does not conflict with other nodes on your network. Enable **Execution Peers** on the gateway you want to use (either your local network's public IP or a StartTunnel gateway) and forward that TCP and UDP port if using your home router.

If you publish **Execution Peers** through a tunnel such as StartTunnel to keep your home IP private, send Nethermind's outbound traffic through that same tunnel as well — otherwise Ethereum peers will still see your home IP when Nethermind initiates outbound connections. If you are using a tunnel only to bypass a router that cannot forward ports, no privacy constraint requires matching them, though keeping inbound and outbound on the same gateway gives Nethermind an accurate advertised IP.

To switch between StartTunnel and your local public IP (for example, if a VPS bandwidth cap is reached):

1. Disable the old public IP on **Execution Peers** and enable the new one.
2. Switch Nethermind's outbound gateway to match the new gateway.
3. Nethermind will not restart while you make these changes. Once both match, the **Peer Network** health check will tell you if Nethermind is still advertising the previous IP — restart Nethermind once to apply the new gateway.

## Connect a wallet

After both Nethermind and your consensus client are synced, copy the private **Wallet RPC** address into your wallet's Ethereum Mainnet network settings (chain ID **1**, currency **ETH**). Your wallet signs transactions locally; never enter your recovery phrase anywhere on the server. Wallet RPC has no application password, so keep it on trusted private addresses only and do not expose it to the public internet. HTTPS clients must trust your StartOS root certificate.

## Exploring your node and the Ethereum network

Under **Actions → Explorer**, two on-demand dashboards let you inspect what your node is seeing without relying on third-party block explorers:

- **Connected Peers**: shows which countries your peers are in (with flag emojis via an on-demand GeoIP lookup), residential/ISP vs. datacenter breakdown, a client-diversity bar chart, a Community Helper badge when you contribute more inbound peer slots than outbound, a detailed per-peer table, and your copyable enode URI.
- **Ethereum Pulse**: reads directly from your own node to show chain head and finality status, live gas and blob fees with 20-block trend sparklines, EIP-1559 ETH burn, recent TPS and block builders, local mempool depth, a table of the latest 16 blocks, and your node's session validation scorecard (blocks, transactions, gas, blobs, and execution speed).

## Backups

Backups save your Nethermind settings and authentication key, while excluding the reconstructible chain database. Shared volumes are backed up separately; after restoring a shared volume, re-grant read/write access and select its new identity in **Settings**.
