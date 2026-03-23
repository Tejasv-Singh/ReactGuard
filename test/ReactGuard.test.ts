import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-toolbox/network-helpers";

/**
 * ReactGuard Test Suite
 * Tests full reactive liquidation flow, health factor calculations,
 * and guardian access control.
 */

const MOCK_ETH = "0x0000000000000000000000000000000000000001";
const ETH_PRICE = ethers.parseUnits("3200", 18);
const ETH_PRICE_CRASHED = ethers.parseUnits("2000", 18);

async function deployFixture() {
  const [owner, user1, user2, liquidator] = await ethers.getSigners();

  const Oracle = await ethers.getContractFactory("MockPriceOracle");
  const oracle = await Oracle.deploy();

  const Lending = await ethers.getContractFactory("MockLendingProtocol");
  const lending = await Lending.deploy(await oracle.getAddress());

  const Guardian = await ethers.getContractFactory("LiquidationGuardian");
  const guardian = await Guardian.deploy(await lending.getAddress());

  // Wire guardian into lending
  await lending.setGuardian(await guardian.getAddress());

  // Seed price
  await oracle.setPrice(MOCK_ETH, ETH_PRICE);

  return { oracle, lending, guardian, owner, user1, user2, liquidator };
}

describe("MockPriceOracle", () => {
  it("sets and gets prices correctly", async () => {
    const { oracle } = await loadFixture(deployFixture);
    const price = await oracle.getPrice(MOCK_ETH);
    expect(price).to.equal(ETH_PRICE);
  });

  it("emits PriceUpdated event on setPrice", async () => {
    const { oracle } = await loadFixture(deployFixture);
    const newPrice = ethers.parseUnits("3500", 18);
    await expect(oracle.setPrice(MOCK_ETH, newPrice))
      .to.emit(oracle, "PriceUpdated")
      .withArgs(MOCK_ETH, newPrice, ETH_PRICE);
  });

  it("reverts on zero price", async () => {
    const { oracle } = await loadFixture(deployFixture);
    await expect(oracle.setPrice(MOCK_ETH, 0)).to.be.revertedWith("Price must be > 0");
  });

  it("only owner can set price", async () => {
    const { oracle, user1 } = await loadFixture(deployFixture);
    await expect(oracle.connect(user1).setPrice(MOCK_ETH, ETH_PRICE))
      .to.be.revertedWith("Not owner");
  });

  it("batch sets prices", async () => {
    const { oracle } = await loadFixture(deployFixture);
    const MOCK_BTC = "0x0000000000000000000000000000000000000002";
    await oracle.setPrices(
      [MOCK_ETH, MOCK_BTC],
      [ethers.parseUnits("3300", 18), ethers.parseUnits("66000", 18)]
    );
    expect(await oracle.getPrice(MOCK_BTC)).to.equal(ethers.parseUnits("66000", 18));
  });
});

describe("MockLendingProtocol", () => {
  it("opens a position with valid health factor", async () => {
    const { lending, user1 } = await loadFixture(deployFixture);
    // 10 ETH @ $3200 = $32,000 collateral, $16,000 debt → HF = 200%
    const collateral = ethers.parseUnits("10", 18);
    const debt = ethers.parseUnits("16000", 18);

    await expect(lending.connect(user1).openPosition(MOCK_ETH, collateral, debt))
      .to.emit(lending, "PositionOpened")
      .withArgs(user1.address, MOCK_ETH, collateral, debt);
  });

  it("reverts on insufficient collateral (HF < 200%)", async () => {
    const { lending, user1 } = await loadFixture(deployFixture);
    // 1 ETH @ $3200 = $3,200 collateral, $3,000 debt → HF = 106% (too low)
    const collateral = ethers.parseUnits("1", 18);
    const debt = ethers.parseUnits("3000", 18);
    await expect(lending.connect(user1).openPosition(MOCK_ETH, collateral, debt))
      .to.be.revertedWith("Insufficient collateral");
  });

  it("correctly computes health factor after price drop", async () => {
    const { oracle, lending, user1 } = await loadFixture(deployFixture);
    const collateral = ethers.parseUnits("10", 18);
    const debt = ethers.parseUnits("16000", 18);
    await lending.connect(user1).openPosition(MOCK_ETH, collateral, debt);

    // Initial HF: 10 * 3200 * 100 / 16000 = 200%
    let hf = await lending.getHealthFactor(user1.address);
    expect(hf).to.equal(200n);

    // Crash price to $2000
    await oracle.setPrice(MOCK_ETH, ETH_PRICE_CRASHED);
    // New HF: 10 * 2000 * 100 / 16000 = 125%
    hf = await lending.getHealthFactor(user1.address);
    expect(hf).to.equal(125n);
  });

  it("allows external liquidation of underwater position", async () => {
    const { oracle, lending, user1, liquidator } = await loadFixture(deployFixture);
    const collateral = ethers.parseUnits("10", 18);
    const debt = ethers.parseUnits("16000", 18);
    await lending.connect(user1).openPosition(MOCK_ETH, collateral, debt);

    // Crash price to make position liquidatable (HF < 150%)
    await oracle.setPrice(MOCK_ETH, ETH_PRICE_CRASHED);

    await expect(lending.connect(liquidator).liquidate(user1.address))
      .to.emit(lending, "PositionLiquidated");
  });

  it("reverts liquidation of healthy position", async () => {
    const { lending, user1, liquidator } = await loadFixture(deployFixture);
    const collateral = ethers.parseUnits("10", 18);
    const debt = ethers.parseUnits("16000", 18);
    await lending.connect(user1).openPosition(MOCK_ETH, collateral, debt);
    await expect(lending.connect(liquidator).liquidate(user1.address))
      .to.be.revertedWith("Position is healthy");
  });

  it("returns correct active user count", async () => {
    const { lending, user1, user2 } = await loadFixture(deployFixture);
    const collateral = ethers.parseUnits("10", 18);
    const debt = ethers.parseUnits("16000", 18);
    await lending.connect(user1).openPosition(MOCK_ETH, collateral, debt);
    await lending.connect(user2).openPosition(MOCK_ETH, collateral, debt);
    const users = await lending.getActiveUsers();
    expect(users.length).to.equal(2);
  });
});

describe("LiquidationGuardian", () => {
  it("only precompile can call _onEvent", async () => {
    const { guardian, user1 } = await loadFixture(deployFixture);
    const fakeData = ethers.AbiCoder.defaultAbiCoder().encode(
      ["uint256", "uint256"],
      [ethers.parseUnits("3000", 18), ethers.parseUnits("3200", 18)]
    );
    await expect(guardian.connect(user1)["_onEvent(bytes)"](fakeData))
      .to.be.revertedWith("Only Somnia Reactivity Precompile");
  });

  it("tracks liquidation history correctly", async () => {
    const { guardian } = await loadFixture(deployFixture);
    const count = await guardian.getLiquidationCount();
    expect(count).to.equal(0n);
  });

  it("returns correct initial stats", async () => {
    const { guardian } = await loadFixture(deployFixture);
    const [liquidations, fired, lastBlock, alertThreshold] = await guardian.getStats();
    expect(liquidations).to.equal(0n);
    expect(fired).to.equal(0n);
    expect(lastBlock).to.equal(0n);
    expect(alertThreshold).to.equal(175n);
  });

  it("owner can update alert threshold", async () => {
    const { guardian, owner } = await loadFixture(deployFixture);
    await guardian.connect(owner).setAlertThreshold(180);
    const [,,,threshold] = await guardian.getStats();
    expect(threshold).to.equal(180n);
  });

  it("rejects alert threshold below liquidation threshold", async () => {
    const { guardian, owner } = await loadFixture(deployFixture);
    await expect(guardian.connect(owner).setAlertThreshold(140))
      .to.be.revertedWith("Must be above liquidation threshold");
  });

  it("non-owner cannot change alert threshold", async () => {
    const { guardian, user1 } = await loadFixture(deployFixture);
    await expect(guardian.connect(user1).setAlertThreshold(180))
      .to.be.revertedWith("Not owner");
  });
});

describe("Full Reactive Flow Simulation", () => {
  it("simulates the complete reactive liquidation path", async () => {
    const { oracle, lending, guardian, owner, user1 } = await loadFixture(deployFixture);

    // 1. User opens position at 200% HF
    const collateral = ethers.parseUnits("10", 18); // 10 ETH
    const debt = ethers.parseUnits("16000", 18);    // $16,000 debt
    await lending.connect(user1).openPosition(MOCK_ETH, collateral, debt);

    let hf = await lending.getHealthFactor(user1.address);
    expect(hf).to.equal(200n);
    console.log("    ✅ Position opened @ 200% HF");

    // 2. Crash price to $2000 (simulates oracle update that triggers Reactivity)
    //    In production, this emit triggers _onEvent() via Somnia Precompile
    await oracle.setPrice(MOCK_ETH, ETH_PRICE_CRASHED);
    hf = await lending.getHealthFactor(user1.address);
    expect(hf).to.equal(125n);
    console.log("    ✅ Price crashed → HF now 125% (liquidatable)");

    // 3. Simulate _onEvent() — in production this is called by the precompile
    //    We impersonate the precompile address for testing
    await ethers.provider.send("hardhat_impersonateAccount", ["0x0000000000000000000000000000000000000100"]);
    await ethers.provider.send("hardhat_setBalance", ["0x0000000000000000000000000000000000000100", "0x56BC75E2D63100000"]);
    const precompileSigner = await ethers.getSigner("0x0000000000000000000000000000000000000100");

    const eventData = ethers.AbiCoder.defaultAbiCoder().encode(
      ["uint256", "uint256"],
      [ETH_PRICE_CRASHED, ETH_PRICE]
    );

    const tx = await guardian.connect(precompileSigner)["_onEvent(bytes)"](eventData);
    const receipt = await tx.wait();

    console.log("    ✅ _onEvent() called by precompile");

    // 4. Verify position was liquidated
    const pos = await lending.positions(user1.address);
    expect(pos[3]).to.equal(false); // active = false
    console.log("    ✅ Position liquidated by guardian");

    // 5. Check guardian stats updated
    const [liquidations, fired] = await guardian.getStats();
    expect(liquidations).to.equal(1n);
    expect(fired).to.equal(1n);
    console.log("    ✅ Guardian stats: liquidations=1, events=1");

    // 6. Verify liquidation history recorded
    const history = await guardian.getLiquidationHistory();
    expect(history.length).to.equal(1);
    expect(history[0].user).to.equal(user1.address);
    expect(history[0].healthFactor).to.equal(125n);
    console.log("    ✅ Liquidation history recorded");

    await ethers.provider.send("hardhat_stopImpersonatingAccount", ["0x0000000000000000000000000000000000000100"]);
  });
});
