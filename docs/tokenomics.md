# JANUS on this testnet

JANUS is the 18-decimal coin. One JANUS is 10^18 base units. The symbol is JAN. Chain id 36530 is set before genesis. A chain that is already running cannot change its id.

## What this kit sets

| Rule | Where |
| --- | --- |
| Chain id 36530 | `.env`, then the genesis files |
| 500,000,000 JANUS at genesis | 499,920,000 in the setup account, and 40,000 locked by each of the two validators |
| About 10 seconds per slot | `SLOT_DURATION_IN_SECONDS` |
| Epoch of 8 slots | `SLOTS_PER_EPOCH` |
| Two genesis validators | `NUMBER_OF_VALIDATORS` |
| Another 500,000,000 JANUS at most | Only when a block includes an ergon. Empty answers mint nothing. |
| Cap 1,000,000,000 | After the cap, no more coins |
| Base fee burn | Only while counted supply is above 500,000,000 JANUS. Otherwise that amount returns to the sender. The tip stays with the proposer. |

There is no switch that burns held coins, and no schedule that takes the supply to zero.

Stake chooses who may write a block. An ergon is a Keccak-256 search. It does not choose the writer. The first four years pay 17 JANUS to the finder and 3 JANUS to the validator who includes the answer. Difficulty starts at 262,144.

The stake-reward preset compiled into the consensus client is not a yearly schedule and it is not this cap. The work-chain preparation sets that stake mint to zero so it does not add coins on top of the cap.
