/**
 * subscribe.ts
 *
 * Registers a Somnia Reactivity on-chain (Solidity) subscription so that
 * the LiquidationGuardian._onEvent() is called every time the MockPriceOracle
 * emits a PriceUpdated event.
 *
 * Prerequisites:
 *   - All contracts deployed (run deploy.ts first)
 *   - Wallet has ≥ 32 STT (required by Somnia Reactivity for on-chain subscriptions)
 *   - npm i @somnia-chain/reactivity viem
 *
 * Run: npx ts-node scripts/subscribe.ts
 */

import { SDK } from "@somnia-chain/reactivity";
import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, createWalletClient, http, parseGwei, keccak256, toBytes } from "viem";
import { defineChain } from "viem";
import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";

dotenv.config();

// ── Chain Definition ──────────────────────────────────────────────────────────
const somniaTestnet = defineChain({
  id: 50312,
  name: "Somnia Testnet",
  network: "somnia-testnet",
  nativeCurrency: { name: "STT", symbol: "STT", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://dream-rpc.somnia.network"] },
    public:  { http: ["https://dream-rpc.somnia.network"] },
  },
});

async function main() {
  // ── Load deployment addresses ───────────────────────────────────────────────
  const deploymentPath = path.join(__dirname, "../frontend/src/lib/deployment.json");
  if (!fs.existsSync(deploymentPath)) {
    throw new Error("deployment.json not found — run deploy.ts first");
  }
  const deployment = JSON.parse(fs.readFileSync(deploymentPath, "utf-8"));
  const { MockPriceOracle: oracleAddress, LiquidationGuardian: guardianAddress } =
    deployment.contracts;

  console.log("\n⚡ ReactGuard — Somnia Reactivity Subscription Setup");
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("   Oracle:   ", oracleAddress);
  console.log("   Guardian: ", guardianAddress);

  // ── Viem clients ───────────────────────────────────────────────────────────
  const account = privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`);

  const publicClient = createPublicClient({
    chain: somniaTestnet,
    transport: http(),
  });
  const walletClient = createWalletClient({
    account,
    chain: somniaTestnet,
    transport: http(),
  });

  const balance = await publicClient.getBalance({ address: account.address });
  console.log("\n   Deployer:", account.address);
  console.log("   Balance: ", Number(balance) / 1e18, "STT");

  if (balance < BigInt("32000000000000000000")) {
    throw new Error("Insufficient STT balance — need at least 32 STT for on-chain subscription");
  }

  // ── Reactivity SDK ─────────────────────────────────────────────────────────
  const sdk = new SDK({ public: publicClient, wallet: walletClient });

  // The event signature we want to subscribe to:
  // PriceUpdated(address indexed token, uint256 newPrice, uint256 oldPrice)
  const EVENT_SIG = keccak256(toBytes("PriceUpdated(address,uint256,uint256)"));
  console.log("\n   Event Signature (topic0):", EVENT_SIG);

  // ── Create Solidity Subscription ──────────────────────────────────────────
  console.log("\n📡 Creating Somnia Reactivity subscription...");
  console.log("   Emitter:  ", oracleAddress, "(MockPriceOracle)");
  console.log("   Handler:  ", guardianAddress, "(LiquidationGuardian._onEvent)");
  console.log("   Gas Limit:", "3,000,000");
  console.log("   Guaranteed:", true);

  const txHash = await sdk.createSoliditySubscription({
    handlerContractAddress: guardianAddress as `0x${string}`,
    emitter: oracleAddress as `0x${string}`,
    eventTopics: [EVENT_SIG],
    gasLimit: 3_000_000n,
    isGuaranteed: true,   // Guaranteed delivery — critical for liquidations
    isCoalesced: false,   // Don't coalesce — we need every price update
    priorityFeePerGas: parseGwei("2"),
    maxFeePerGas: parseGwei("10"),
  });

  if (txHash instanceof Error) {
    throw new Error(`Failed to create subscription: ${txHash.message}`);
  }

  console.log("\n   ⏳ Waiting for transaction...", txHash);
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  console.log("   ✅ Subscription created! Block:", receipt.blockNumber);

  // ── Extract subscription ID from logs ─────────────────────────────────────
  // The precompile emits a SubscriptionCreated event we can parse
  console.log("\n   Transaction receipt:", receipt.transactionHash);

  // Save subscription info
  const subInfo = {
    txHash,
    blockNumber: receipt.blockNumber.toString(),
    subscribedAt: new Date().toISOString(),
    oracleAddress,
    guardianAddress,
    eventSignature: EVENT_SIG,
  };

  fs.writeFileSync(
    path.join(__dirname, "../subscription.json"),
    JSON.stringify(subInfo, null, 2)
  );

  console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("🎉 Somnia Reactivity subscription is LIVE!");
  console.log("   LiquidationGuardian._onEvent() will now be called");
  console.log("   automatically on every PriceUpdated event from");
  console.log("   the oracle — fully on-chain, no backend needed.");
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});
