# Janus testnet

Chain id 36530. The coin is JANUS, symbol JAN. An address is JAN and then 40 hex characters. That label is not part of the 20-byte account.

This folder holds the chain scripts and the explorer. Do not put real value on this testnet. Audits are not finished.

The explorer reads the node on the same machine. It does not hold keys. The node answers only at `http://127.0.0.1:8545`. The public address for the pages is `testnet.januschain.xyz`.

## First time on the VPS

Run this once as root. It creates the Linux user `janus`, installs Docker and Go, and does not turn on a firewall. It does not stop or delete anything already on the machine.

```bash
git clone https://github.com/JanusChain/Chain-and-Explorer.git /opt/janus
cd /opt/janus
bash scripts/00-vps-bootstrap.sh
```

Then leave root:

```bash
sudo -iu janus
cd /opt/janus
```

## New genesis

Each script can be run again. Existing secret files are left alone. If a command prints a seed, a phrase, or a password, leave it on the server. Do not copy it into a chat.

```bash
bash scripts/01-clone-sources.sh
bash scripts/02-prepare-secrets.sh
bash scripts/03c-address-prefix.sh
bash scripts/03-create-deployer-address.sh
bash scripts/04-write-genesis-config.sh
bash scripts/05-generate-genesis.sh
bash scripts/06-build-clients.sh
```

The build needs several gigabytes of memory. 16 GB is comfortable.

Before the new node starts, nothing else can be listening on port 8545. Stop that process and leave its files where they are.

```bash
sudo -iu janus
cd /opt/janus
bash scripts/07-start-node.sh
bash scripts/08-status.sh
```

`bash scripts/09-stop-node.sh` in this folder stops the new node. It does not delete chain data or keys.

## Explorer

Still as root, after the node is up:

```bash
cp /opt/janus/deploy/janus-explorer.service /etc/systemd/system/janus-explorer.service
systemctl daemon-reload
systemctl enable --now janus-explorer
curl -s http://127.0.0.1:8787/api/status
```

The explorer listens on this machine only. CloudPanel is what the public domain talks to.

## The domain

1. Where `januschain.xyz` is managed, add an A record. The host is `testnet`. The value is this VPS address.
2. In CloudPanel, add a site for `testnet.januschain.xyz`.
3. Open that site’s Vhost. Replace the `location /` block that serves files with:

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

4. Leave the certificate lines CloudPanel already wrote. Use its SSL button to issue a certificate.
5. Do not publish ports 8545, 8551, 4000, or 3500. Do not turn on a firewall that is not already there.

## If the new chain stays at block zero

A new genesis has a start time a few minutes ahead. If the node is started long after that time, it waits on slots that were never produced and the block number stays `0x0`. Only then, and only in `/opt/janus`:

```bash
bash scripts/10-refresh-genesis-clock.sh
bash scripts/07-start-node.sh
```

That throws away blocks already saved by this new chain. It does not touch any other folder.
