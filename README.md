# ⚡ ReactGuard — Reactive Liquidation Guardian

> **Somnia Reactivity Mini Hackathon Submission**
> Built on Somnia Native On-chain Reactivity · Zero backend · Zero keepers · Fully trustless

---

## 🧠 The Problem

Traditional DeFi liquidation relies on **off-chain keeper bots** to monitor positions and trigger liquidations when collateral drops. This creates critical failure points:

- ❌ Bots can fail, lag, or be front-run
- ❌ Relies on centralised infrastructure
- ❌ Liquidation delay = bad debt accumulates
- ❌ Not truly decentralised

## ✅ The ReactGuard Solution

ReactGuard uses **Somnia Native On-chain Reactivity** to eliminate the bot entirely. The guardian *is* the blockchain — it reacts to price changes atomically in the same block, with no external coordination.

```
Price drops → PriceUpdated event emitted → Somnia Reactivity Precompile fires
           → LiquidationGuardian._onEvent() called in same block
           → All underwater positions liquidated atomically
```

**No backend. No cron jobs. No keeper bots. Just on-chain reactivity.**

---

## 🏗️ Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│                         SOMNIA TESTNET                             │
│                                                                    │
│  ┌─────────────────┐    PriceUpdated()   ┌─────────────────────┐  │
│  │ MockPriceOracle │ ──────────────────► │ Somnia Reactivity   │  │
│  │                 │    (event emitted)  │ Precompile 0x0100   │  │
│  └─────────────────┘                    └──────────┬──────────┘  │
│                                                     │              │
│                                          _onEvent() │ same block  │
│                                                     ▼              │
│  ┌─────────────────┐   liquidate(user)  ┌─────────────────────┐  │
│  │ MockLending     │ ◄─────────────────── │ LiquidationGuardian │  │
│  │ Protocol        │                    │                     │  │
│  └─────────────────┘                    └─────────────────────┘  │
└────────────────────────────────────────────────────────────────────┘
         ▲  WebSocket / polling
┌────────┴──────────┐
│  ReactGuard dApp  │  (React frontend — live health dashboard)
└───────────────────┘
```

### Smart Contracts

| Contract | Role |
|---|---|
| `MockPriceOracle.sol` | Simulated price oracle. Emits `PriceUpdated(address,uint256,uint256)` — the reactivity trigger. |
| `MockLendingProtocol.sol` | Simplified lending protocol. Tracks user positions and computes health factors. |
| `LiquidationGuardian.sol` | **The reactive contract.** `_onEvent()` is called by the Somnia Reactivity Precompile on every price update. Scans and liquidates all underwater positions in the same block. |

---

## ⚡ How Somnia Reactivity Is Used

### On-Chain Subscription

```typescript
// scripts/subscribe.ts
const txHash = await sdk.createSoliditySubscription({
  handlerContractAddress: guardianAddress,   // LiquidationGuardian
  emitter: oracleAddress,                    // MockPriceOracle
  eventTopics: [keccak256("PriceUpdated(address,uint256,uint256)")],
  gasLimit: 3_000_000n,
  isGuaranteed: true,   // critical — every price update must be handled
  isCoalesced: false,   // don't skip any event
});
```

### The Reactive Handler

```solidity
// contracts/LiquidationGuardian.sol

address public constant REACTIVITY_PRECOMPILE = address(0x0100);

modifier onlyPrecompile() {
    require(msg.sender == REACTIVITY_PRECOMPILE, "Only Somnia Reactivity Precompile");
    _;
}

/**
 * @notice Called automatically by Somnia Reactivity when PriceUpdated fires.
 *         Scans ALL active lending positions and liquidates any below threshold.
 *         Happens atomically in the SAME BLOCK as the price update. No backend.
 */
function _onEvent(bytes calldata eventData) external onlyPrecompile {
    totalEventsFired++;
    lastEventBlock = block.number;
    (uint256 newPrice,) = abi.decode(eventData, (uint256, uint256));
    emit ReactivityTriggered(block.number, address(0), newPrice);
    _scanAndLiquidate(); // scan every position, liquidate all unhealthy ones
}
```

### Health Factor Formula

```
healthFactor = (collateralValueUSD * 100) / debtUSD

>= 200%    Healthy  (green)
175–200%   At Risk  (yellow)  — Guardian emits PositionAtRisk event
150–175%   Warning  (orange)
< 150%     LIQUIDATABLE — Guardian calls liquidate() atomically
```

---

## 🚀 Quick Start

### Prerequisites

- Node.js 18+
- MetaMask with Somnia Testnet (Chain ID: 50312, RPC: https://dream-rpc.somnia.network)
- Test STT tokens from the [Telegram faucet](https://t.me/+XHq0F0JXMyhmMzM0)

### 1. Clone & Install

```bash
git clone https://github.com/YOUR_USERNAME/reactguard
cd reactguard
npm install
cd frontend && npm install && cd ..
```

### 2. Configure Environment

```bash
cp .env.example .env
# Edit .env — add your PRIVATE_KEY
```

### 3. Compile Contracts

```bash
npm run compile
```

### 4. Deploy to Somnia Testnet

```bash
npm run deploy
```

Expected output:
```
🚀 Deploying ReactGuard to Somnia Testnet
   Deployer: 0xYourAddress · Balance: 100 STT

✅ MockPriceOracle:      0xOracle...
✅ MockLendingProtocol:  0xLending...
✅ LiquidationGuardian:  0xGuardian...
✅ Guardian registered in LendingProtocol
✅ ETH/BTC/SOL prices seeded

📄 Deployment saved to frontend/src/lib/deployment.json
```

After deploying, copy the three addresses into your `.env` as `VITE_*` variables.

### 5. Register Somnia Reactivity Subscription

```bash
npm run subscribe
```

> Requires **32+ STT** in the deployer wallet for subscription staking.

```
✅ Subscription created!
   LiquidationGuardian._onEvent() will now fire automatically
   on every PriceUpdated event — no backend needed.
```

### 6. Run the Frontend

```bash
npm run frontend
# Open http://localhost:5173
```

---

## 🎮 Demo Walkthrough

1. **Connect** MetaMask to Somnia Testnet in the dApp
2. **Open a Position** (Positions tab) — e.g. 10 ETH collateral, $20,000 debt (~HF 160%)
3. **Crash the price** (Oracle tab) — set ETH to $2,500
4. **Watch the reactivity flow:**
   - `PriceUpdated` event emitted on-chain
   - Somnia Reactivity Precompile calls `_onEvent()` in the same block
   - Guardian scans all positions, HF < 150% → `liquidate()` called atomically
   - Live Event Feed in the dashboard shows every step in real time
   - Stats counter increments

**No bot. No backend. Pure on-chain reactivity.**

---

## 📁 Project Structure

```
reactguard/
├── contracts/
│   ├── MockPriceOracle.sol          # Emits PriceUpdated — the reactivity trigger
│   ├── MockLendingProtocol.sol      # Lending logic + health factor tracking
│   └── LiquidationGuardian.sol      # ⚡ Core reactive contract
├── scripts/
│   ├── deploy.ts                    # Deploy all contracts + seed prices
│   └── subscribe.ts                 # Register Somnia Reactivity subscription
├── frontend/
│   └── src/
│       ├── App.tsx                  # Full dashboard UI (positions, oracle, events)
│       ├── hooks/useReactivity.ts   # Off-chain reactivity WebSocket hook
│       └── lib/
│           ├── abis.ts              # Contract ABIs
│           └── chain.ts             # Somnia Testnet viem config
├── hardhat.config.ts
├── package.json
└── .env.example
```

---

## 🏆 Judging Criteria

| Criterion | ReactGuard |
|---|---|
| **Technical Excellence** | Three clean Solidity contracts with role-based access, try/catch per position, event-driven architecture. `_onEvent()` is gas-optimised. |
| **Real-Time UX** | Live health gauge for every position, live event feed showing each step of the reactivity chain, auto-refreshing price cards. |
| **Somnia Integration** | Deployed on Somnia Testnet (Chain ID 50312). Uses `createSoliditySubscription()` from the SDK. Guardian strictly enforces `onlyPrecompile` — only the Reactivity Precompile at `0x0100` can call `_onEvent()`. |
| **Potential Impact** | Directly replaces centralised keeper bots across all DeFi protocols on Somnia. The pattern generalises to automated rebalancing, cross-contract orchestration, stop-loss execution, and more. |

---

## 🔮 Extensions & Future Work

- **Partial liquidations** — restore health with minimal collateral seized
- **Multi-oracle aggregation** — subscribe to N price sources, use on-chain median
- **Flash-loan liquidations** — atomic liquidate + repay in one transaction
- **Cross-protocol guardian** — one reactive contract guarding multiple lending pools
- **Reactive alert system** — emit warnings to an on-chain notification registry

---

## 📋 Deployed Contracts (Somnia Testnet)

> Fill in after running `npm run deploy`:

| Contract | Address |
|---|---|
| MockPriceOracle | `0x...` |
| MockLendingProtocol | `0x...` |
| LiquidationGuardian | `0x...` |

**Explorer:** https://somnia-testnet.socialscan.io

---

## 🔗 Resources

- [Somnia Docs](https://docs.somnia.network)
- [Somnia Reactivity](https://docs.somnia.network/developer/reactivity)
- [Somnia Testnet Faucet](https://t.me/+XHq0F0JXMyhmMzM0)
- [Twitter/X @SomniaDevs](https://x.com/SomniaDevs)

---

MIT License
