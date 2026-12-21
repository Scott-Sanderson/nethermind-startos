# Nethermind

Nethermind needs a separate Ethereum consensus client, such as **Nimbus**, to follow the chain. Plan for 32 GB of RAM as the minimum (64 GB if you also run Bitcoin, Mempool or other heavy services) and a fast SSD of 2 TB or more.

## Documentation

- [Nethermind documentation](https://docs.nethermind.io/) — the upstream configuration, sync, pruning and JSON-RPC reference

## What you get on StartOS

- **Wallet RPC** — a private Ethereum JSON-RPC endpoint for your own wallets and apps.
- **Peer Network** — the peer-to-peer port Nethermind uses to talk to the Ethereum network.
- A private Engine API that a consensus client on this server, such as Nimbus, connects to automatically.
- Blockchain storage on the StartOS data drive or on a shared volume you grant it.
- **Connected Peers** and **Ethereum Pulse**, two dashboards that read only from your own node.

## Getting set up

1. Run **Settings** when StartOS asks for it. Choose where to store the blockchain — the StartOS data drive or a shared volume on a local disk that you have granted Nethermind read/write access to (network volumes are not supported) — and check the **Memory profile**, which is preselected for your server's RAM:
   - **Shared Server** (~12–16 GiB for Nethermind plus its consensus client) leaves room for other services. It is recommended on a 32 GB server.
   - **Dedicated Node** (~20–24 GiB or more) uses larger caches for faster sync and RPC. It is recommended on a 64 GB server, and is hidden when the server has too little RAM for it.
2. In the same form, pick how much history to keep. **Rolling expiry** (the default) keeps about five months of blocks and receipts and needs at least 750 GiB. **Post-Merge history** needs 1.3 TiB or more and **Full block history** 1.8 TiB or more. Changing storage later starts a new sync on the new location; switching to more history may too.
3. Install and start a consensus client such as **Nimbus**. Nethermind cannot sync without one.
4. Start Nethermind and watch **Execution Sync** on the **Dashboard**. Avoid restarting Nethermind during it: some stages start over after a restart.
5. Wait until both Nethermind and your consensus client report synced before relying on balances or sending transactions.

## Using Nethermind

### Connect a wallet

Run **Actions → Wallet RPC URL** and copy one of the URLs into your wallet as a custom Ethereum Mainnet network (chain ID **1**, currency **ETH**). It works with MetaMask, Rabby and other wallets that accept a custom HTTPS RPC URL. After you install or restore Nethermind, StartOS shows a task that opens this action until you run it or dismiss it. Your wallet signs transactions on your device; never enter a recovery phrase anywhere on the server.

Your node serves Ethereum Mainnet only. A transaction on another network (OP Mainnet, Base, Arbitrum) does not pass through it, even from the same wallet and address. Some wallet features also broadcast through the wallet's own service: MetaMask does this, for example, when you pay the network fee in USDC instead of ETH.

The addresses listed under **Interfaces → Wallet RPC (needs token)** do not work as shown: each ends in a placeholder (`token-from-Actions-Wallet-RPC-URL` in English) where your token belongs (a narrow window hides the end of a long address). A wallet given one of them reports that it cannot connect (MetaMask says it could not fetch the chain ID), and an `https://` address opened in a browser tells you to come here (an `http://` address only says "HTTPS required"). Always copy the URL from the action. It lists one URL for each HTTPS address enabled for Wallet RPC; choose one that the device running your wallet can reach.

Treat the tokenized URL like a password — anyone with it can query your node and broadcast signed transactions. If you ever suspect it was exposed, run **Actions → Wallet RPC URL** with **Generate a new token** turned on; the proxy stops accepting the old URL without restarting Nethermind. This works even while every HTTPS address is disabled; the action then confirms the new token without returning a URL. A wallet using an HTTPS `.local` or LAN IP address must trust your server's root certificate (or use a public domain with Let's Encrypt).

**Wallet RPC** on the **Dashboard** uses the latest block's timestamp, by your server's clock, to tell whether the node is ready for a wallet. If Nethermind is still catching up to the chain or the latest block was more than 36 seconds old at the last check, the dashboard warns that wallet data may be stale. A wallet can still connect while the node catches up. After the first sync Nethermind spends a while downloading older blocks; Wallet RPC is ready during that time as long as new blocks keep arriving.

### Peer connections

Nethermind finds outbound peers on its own. To also accept inbound peers, which helps the network, enable a public IP on **Peer Network** and forward its TCP and UDP port on your router if you use your home connection. If the port you choose clashes with another node on your network, change **Execution peer port** in **Settings**. After changing it, re-enable any public address you use on **Peer Network** and update the router's forward if you use one.

If you publish **Peer Network** through a tunnel such as StartTunnel to keep your home IP private, send Nethermind's outbound traffic through that tunnel too; otherwise the Ethereum peers Nethermind connects to will see your home IP. If you use a tunnel only because your router cannot forward ports, there is nothing to change.

To move peer traffic between gateways, enable the public IP on the new gateway for **Peer Network**, disable the old one, and switch Nethermind's outbound traffic to the same gateway. Nethermind keeps running while you do this. When both match, **Peer Network** tells you whether Nethermind is still advertising the old address; if so, restart it once.

### Explorer

- **Connected Peers** shows the clients your peers run, how many connect inbound and outbound, a table of every peer, and your node's enode address for peering with it directly.
- **Ethereum Pulse** shows the chain head and finality, current gas and blob fees with recent trends, ETH burned, recent block builders, your local mempool, and how many blocks and transactions your node has validated since it last started.

Both need Nethermind to be running and read only from your own node.

### Disk space

**Disk Space** warns when less than 250 GiB is free, which Nethermind needs to prune old state, and fails below 50 GiB, when you also get a notification. Free space on the drive or move to a larger volume before it runs out.
