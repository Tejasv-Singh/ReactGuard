import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

/**
 * Deploy script for ReactGuard — Reactive Liquidation Guardian
 *
 * Deploys:
 *   1. MockPriceOracle
 *   2. MockLendingProtocol (wired to oracle)
 *   3. LiquidationGuardian  (wired to lending protocol)
 *
 * Then seeds the oracle with initial token prices.
 *
 * Run: npx hardhat run scripts/deploy.ts --network somniaTestnet
 */

// Mock token addresses (deterministic addresses for demo)
const MOCK_ETH  = "0x0000000000000000000000000000000000000001";
const MOCK_BTC  = "0x0000000000000000000000000000000000000002";
const MOCK_SOL  = "0x0000000000000000000000000000000000000003";

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("\n🚀 Deploying ReactGuard to Somnia Testnet");
  console.log("   Deployer:", deployer.address);
  console.log("   Balance: ", ethers.formatEther(await ethers.provider.getBalance(deployer.address)), "STT\n");

  // ── 1. Deploy MockPriceOracle ─────────────────────────────────────────────────
  console.log("📡 Deploying MockPriceOracle...");
  const Oracle = await ethers.getContractFactory("MockPriceOracle");
  const oracle = await Oracle.deploy();
  await oracle.waitForDeployment();
  const oracleAddress = await oracle.getAddress();
  console.log("   ✅ MockPriceOracle:", oracleAddress);

  // ── 2. Deploy MockLendingProtocol ─────────────────────────────────────────────
  console.log("\n📦 Deploying MockLendingProtocol...");
  const Lending = await ethers.getContractFactory("MockLendingProtocol");
  const lending = await Lending.deploy(oracleAddress);
  await lending.waitForDeployment();
  const lendingAddress = await lending.getAddress();
  console.log("   ✅ MockLendingProtocol:", lendingAddress);

  // ── 3. Deploy LiquidationGuardian ─────────────────────────────────────────────
  console.log("\n🛡️  Deploying LiquidationGuardian...");
  const Guardian = await ethers.getContractFactory("LiquidationGuardian");
  const guardian = await Guardian.deploy(lendingAddress);
  await guardian.waitForDeployment();
  const guardianAddress = await guardian.getAddress();
  console.log("   ✅ LiquidationGuardian:", guardianAddress);

  // ── 4. Wire Guardian into LendingProtocol ─────────────────────────────────────
  console.log("\n🔗 Wiring contracts...");
  const setGuardianTx = await lending.setGuardian(guardianAddress);
  await setGuardianTx.wait();
  console.log("   ✅ Guardian registered in LendingProtocol");

  // ── 5. Seed initial prices ─────────────────────────────────────────────────────
  console.log("\n💱 Seeding initial token prices...");
  const prices = [
    { token: MOCK_ETH, name: "ETH",  price: ethers.parseUnits("3200", 18) },  // $3200
    { token: MOCK_BTC, name: "BTC",  price: ethers.parseUnits("65000", 18) }, // $65000
    { token: MOCK_SOL, name: "SOL",  price: ethers.parseUnits("150", 18) },   // $150
  ];

  for (const p of prices) {
    const tx = await oracle.setPrice(p.token, p.price);
    await tx.wait();
    console.log(`   ✅ ${p.name} price set: $${ethers.formatUnits(p.price, 18)}`);
  }

  // ── 6. Persist deployment addresses ───────────────────────────────────────────
  const deployment = {
    network: "somniaTestnet",
    chainId: 50312,
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
    contracts: {
      MockPriceOracle: oracleAddress,
      MockLendingProtocol: lendingAddress,
      LiquidationGuardian: guardianAddress,
    },
    tokens: {
      MOCK_ETH,
      MOCK_BTC,
      MOCK_SOL,
    },
  };

  const outPath = path.join(__dirname, "../frontend/src/lib/deployment.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(deployment, null, 2));
  console.log("\n📄 Deployment saved to frontend/src/lib/deployment.json");

  // ── Summary ───────────────────────────────────────────────────────────────────
  console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("🎉 ReactGuard deployed successfully!");
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("   Oracle:   ", oracleAddress);
  console.log("   Lending:  ", lendingAddress);
  console.log("   Guardian: ", guardianAddress);
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("\n⚡ Next: run  npx ts-node scripts/subscribe.ts  to register");
  console.log("   the Somnia Reactivity subscription for the Guardian.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
