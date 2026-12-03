<p align="center">
  <img src="docs/media/janus-logo.jpg" width="220" alt="Janus, a Roman gateway with a silver face and a gold face">
</p>

<h1 align="center">Janus</h1>

<p align="center"><strong>Deflationary PoW + PoS Layer 1 Post Quantum Chain</strong></p>

<p align="center">Janus is a Deflationary Proof of work and proof of stake Layer 1 Post Quantum Chain with Optional Privacy built from the start. Private.</p>

<p align="center">
  <a href="https://testnet.januschain.xyz">Open the explorer</a>
  &nbsp;·&nbsp;
  <a href="https://januschain.xyz">januschain.xyz</a>
</p>

<p align="center">
  <img src="docs/media/explorer.jpg" alt="The Janus explorer on chain 36530, listing live blocks next to a plain-English reading of a row">
</p>

This repository is the testnet and the public explorer. Chain id **36530**. The coin is **JANUS**, symbol **JAN**. Eighteen decimals. An address is shown as `JAN` plus forty hexadecimal characters, over a 20-byte account. The prefix is a label. It is not part of the 20 bytes, and it does not make a wallet from another chain compatible.

The explorer is the public window. It shows blocks, accounts, holders, and the stake allowed to propose. It does not hold keys. There is no price on the page.

This is a testnet. Do not put real value on it. Audits of the client are not finished. No model is signing.

## What you can do in the window

<p align="center">
  <img src="docs/media/home.jpg" alt="The Janus homepage gateway, titled Proof of Work plus Proof of Stake">
</p>

The pages are the product a visitor actually touches.

| Page | What it is for |
| --- | --- |
| Blocks | The chain as it is being written. A missed slot is a gap, not a blank block. |
| Validators | Who may propose. Entry is 40,000 JANUS. Ejection is 20,000. |
| Holders | Addresses that still have a balance. A large row is not a recommendation. |
| Faucet | 10 JANUS, once per address each day. It will not fund a validator. |
| Apply | A request for a seat. A yes does not send the 40,000 JANUS bond. |
| Wallet | A spending account in the browser. The seed is 51 bytes. It is not the validator key. |
| Contracts | Compile here. Publish from the wallet. A successful compile is not an audit. |
| Ergon | The Keccak-256 search. No signature is required to look. Inclusion is what pays. |

The longer explanation of the rules lives at [januschain.xyz](https://januschain.xyz). If that site and the explorer disagree about a height or a balance, use the explorer.

## Stake assigns the pen

<p align="center">
  <img src="docs/media/rules.jpg" alt="The four rules on the homepage: stake, work, privacy, and ML-DSA-87">
</p>

Time is a sequence of slots of about ten seconds. Eight slots make an epoch. The proposer for a slot is chosen from stake before the slot opens. Two genesis validators are doing that work today. Each locked 40,000 JANUS. At most eight new validators can enter in one epoch. Falling through 20,000 JANUS of effective balance gives up the seat.

If the assigned validator misses the turn, the slot stays empty. The next slot does not inherit the job. Parent links point at the previous block that exists. Walking the integers is how you notice the misses. Walking the hashes is how you follow the chain.

A model does not choose the proposer, and a model does not hold the key. The written rule is that a model may draft and a separate signer may refuse. The two seats running now are ordinary stake.

## The ergon is the other half

<p align="center">
  <img src="docs/media/janus-protocol.jpg" alt="A protocol illustration in blue marble, gold, and rose stone">
</p>

Stake decides who may write the block. The ergon decides whether that block mints. It is one Keccak-256 search. The hash covers:

- chain id 36530
- the slot
- the parent block
- the payout address
- a nonce

The tag on the work is the six-byte string `JANUS1`. The genesis text of the work is `janus-work-v1`. Difficulty starts at **262,144**. Change the parent, the slot, or the payout address and the puzzle is a different puzzle. A finder cannot stockpile answers against yesterday's block.

One answer is allowed in a block. For the first four years an included answer pays **17 JANUS** to the payout address inside the work and **3 JANUS** to the validator who included it. Those are two credits, not one blended payment. A block with no answer mints nothing, even when the proposer did the job. Past the supply cap, a valid answer can still be included and still mints zero.

The search needs no signature. The wallet phrase is for spending the 17 later, from the address you hashed in before you started.

## Supply, fees, and the word deflationary

<p align="center">
  <img src="docs/media/janus-token.jpg" alt="The JANUS coin, two faces on one piece, above rose marble">
</p>

| | |
| --- | --- |
| Genesis | 500,000,000 JANUS |
| Of which | 499,920,000 in the setup account, 40,000 locked by each of two validators |
| Further mint | Up to 500,000,000, only from an included ergon |
| Cap | 1,000,000,000 JANUS |
| Base fee | Starts at 1 gwei. A plain transfer is 0.000021 JANUS |
| Burn | Only while counted supply is above 500,000,000. Otherwise the base fee returns to the sender |
| Tip | Always to the proposer |

Held coins are not taxed for existing. There is no path that burns the supply down to zero. While the 17 and the 3 are still being paid, new coins usually outrun the burn. Deflationary means that fee rule. It does not mean a balance shrinks overnight.

One JANUS is 10<sup>18</sup> base units. The explorer divides before it shows the short form. A raw integer with eighteen zeros is the unit, not a fortune.

## Post-quantum means the signature

<p align="center">
  <img src="docs/media/janus-hero.jpg" alt="The Janus gateway: blue columns, a silver young face, and a gold older face">
</p>

Most account chains check a signature with elliptic-curve math. Shor's algorithm is built for that problem. It does not make the search a little faster. It removes the trapdoor, including for signatures already stored.

Janus does not use that lock. Validator duty and spending accounts both use **ML-DSA-87**, FIPS 204. They are not the same key. There is no classical fallback.

A validator public key is **2,592 bytes**. A validator signature is **4,627 bytes**. A spending seed is **51 bytes**, which the wallet can show as 36 words. Transfers are heavier than a short classical signature. That cost is accepted. Fork `0x10000038` is the rule set a client has to match. The chain id is how a transaction knows which network it belongs to. They are different checks.

Signing a second spend does not burn the key and does not consume a one-time leaf. The chain's nonce is what moves.

## A note, if you want one

Public is the default. Blocks, transfers, holders, and validators stay readable. Optional privacy is built in, under the package name `janusprivacy`. A private note hides the amount. The account that holds it stays named, which is what stops someone else from taking the coins. The whole note moves. It does not split. The step is 0.001 JANUS, and the largest note is 16,777.215 JANUS. Lose the note and the coins in it cannot come back.

Privacy does not hide the validator set, and it does not change the slot, the bond, or the 17 and the 3.

## The two faces

<p align="center">
  <img src="docs/media/janus-lore.jpg" alt="The two faces of Janus, silver and gold, in one niche">
</p>

The picture is a doorway. One direction is the record already kept. The other is the block that has not been signed. Everything a visitor needs in order to judge the testnet is on the other side of that door: the explorer, the coin, the two keys, and the rule that an empty answer mints nothing.

Open [testnet.januschain.xyz](https://testnet.januschain.xyz). Read a block before you trust a sentence about one.
