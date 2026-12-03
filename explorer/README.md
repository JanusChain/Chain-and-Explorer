# The Janus explorer

The public window on the Janus testnet. Chain id **36530**. The coin is **JANUS**, symbol **JAN**.

Open it at [testnet.januschain.xyz](https://testnet.januschain.xyz).

<p align="center">
  <img src="../docs/media/explorer.jpg" alt="Blocks on the Janus explorer, with chain 36530 in the bar and the latest rows beside a short reading of how a row works">
</p>

The page reads the chain and shows it. It does not hold spending keys, and it does not hold validator keys. There is no price on the screen.

You can look up a block, a transaction, or a JAN address. Holders are addresses that still have a balance. Validators are the seats allowed to propose: 40,000 JANUS to enter, 20,000 to be removed. The faucet pays 10 JANUS once per address each day, and it will not post a validator bond. The wallet creates a spending account in the browser. Contracts compile here and publish from that wallet. Ergon is the Keccak-256 search, and it does not ask you to sign.

A missed slot is a gap in the list. An empty answer is a real block that minted nothing. Those are different, and the page is built so you can tell them apart.

The project story, the supply, and the two ML-DSA-87 keys are in the [repository introduction](../README.md) and on [januschain.xyz](https://januschain.xyz).

Do not put real value on this testnet. Audits are not finished. No model is signing.
