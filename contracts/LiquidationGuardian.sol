// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface ILendingProtocol {
    function liquidate(address user) external;
    function getHealthFactor(address user) external view returns (uint256);
    function getActiveUsers() external view returns (address[] memory);
    function LIQUIDATION_THRESHOLD() external view returns (uint256);
    function positions(address user) external view returns (
        uint256 collateral,
        uint256 debt,
        address collateralToken,
        bool active,
        uint256 openedAt
    );
}

/**
 * @title LiquidationGuardian
 * @notice Reactive smart contract powered by Somnia Reactivity.
 *
 *  ┌──────────────────────────────────────────────────────────────────┐
 *  │  HOW REACTIVITY WORKS HERE                                       │
 *  │                                                                  │
 *  │  1. The Somnia Reactivity Precompile (0x0100) holds a           │
 *  │     subscription that watches MockPriceOracle for               │
 *  │     PriceUpdated(address,uint256,uint256) events.               │
 *  │                                                                  │
 *  │  2. When a price update is detected in a block, the             │
 *  │     precompile atomically calls _onEvent() on THIS contract.    │
 *  │                                                                  │
 *  │  3. _onEvent() scans all active lending positions and           │
 *  │     auto-liquidates any that are below the health threshold.    │
 *  │                                                                  │
 *  │  No backend. No keepers. No polling. Fully decentralised. ✓     │
 *  └──────────────────────────────────────────────────────────────────┘
 */
contract LiquidationGuardian {
    // Somnia Reactivity Precompile address — the ONLY caller allowed for _onEvent
    address public constant REACTIVITY_PRECOMPILE = address(0x0100);

    ILendingProtocol public lendingProtocol;
    address public owner;

    // Statistics
    uint256 public totalLiquidations;
    uint256 public totalEventsFired;
    uint256 public lastEventBlock;

    // Alert threshold — emit warning before liquidation threshold
    uint256 public alertThreshold = 175; // warn at 175%, liquidate below 150%

    struct LiquidationRecord {
        address user;
        uint256 healthFactor;
        uint256 timestamp;
        uint256 blockNumber;
    }
    LiquidationRecord[] public liquidationHistory;

    event ReactivityTriggered(uint256 blockNumber, address indexed token, uint256 newPrice);
    event PositionLiquidatedByGuardian(address indexed user, uint256 healthFactor, uint256 timestamp);
    event PositionAtRisk(address indexed user, uint256 healthFactor);
    event AlertThresholdUpdated(uint256 newThreshold);
    event LendingProtocolUpdated(address indexed newProtocol);

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    modifier onlyPrecompile() {
        require(msg.sender == REACTIVITY_PRECOMPILE, "Only Somnia Reactivity Precompile");
        _;
    }

    constructor(address _lendingProtocol) {
        lendingProtocol = ILendingProtocol(_lendingProtocol);
        owner = msg.sender;
    }

    // ─── Somnia Reactivity Entry Point ───────────────────────────────────────────

    /**
     * @notice Called automatically by the Somnia Reactivity Precompile (0x0100)
     *         when a PriceUpdated event is emitted by the MockPriceOracle.
     *
     *         Event ABI: PriceUpdated(address indexed token, uint256 newPrice, uint256 oldPrice)
     *         The indexed `token` is encoded in topics[1]; newPrice and oldPrice in data.
     *
     * @param eventData ABI-encoded event data (non-indexed params): (uint256 newPrice, uint256 oldPrice)
     *                  The emitter address and topics are handled by the precompile subscription.
     */
    function _onEvent(bytes calldata eventData) external onlyPrecompile {
        totalEventsFired++;
        lastEventBlock = block.number;

        // Decode the non-indexed event parameters
        // PriceUpdated(address indexed token, uint256 newPrice, uint256 oldPrice)
        // Note: `token` is indexed so it's in topics, not data — we decode the rest
        (uint256 newPrice, uint256 oldPrice) = abi.decode(eventData, (uint256, uint256));

        // Emit for off-chain visibility
        // (token address available from precompile context; we emit a generic trigger)
        emit ReactivityTriggered(block.number, address(0), newPrice);

        // ── Core Logic: Scan and Guardian-Liquidate ──────────────────────────────
        _scanAndLiquidate();
    }

    /**
     * @notice Fallback for subscriptions that pass full event bytes including selector.
     *         Some Reactivity versions pass topics+data concatenated.
     */
    function _onEvent(address token, uint256 newPrice, uint256 oldPrice) external onlyPrecompile {
        totalEventsFired++;
        lastEventBlock = block.number;

        emit ReactivityTriggered(block.number, token, newPrice);
        _scanAndLiquidate();
    }

    // ─── Internal Logic ──────────────────────────────────────────────────────────

    function _scanAndLiquidate() internal {
        address[] memory users = lendingProtocol.getActiveUsers();
        uint256 threshold = lendingProtocol.LIQUIDATION_THRESHOLD();

        for (uint256 i = 0; i < users.length; i++) {
            address user = users[i];
            uint256 health = lendingProtocol.getHealthFactor(user);

            if (health < threshold) {
                // Position is underwater — liquidate atomically in same block as price update
                try lendingProtocol.liquidate(user) {
                    totalLiquidations++;
                    liquidationHistory.push(LiquidationRecord({
                        user: user,
                        healthFactor: health,
                        timestamp: block.timestamp,
                        blockNumber: block.number
                    }));
                    emit PositionLiquidatedByGuardian(user, health, block.timestamp);
                } catch {
                    // Position may have already been liquidated by another source; skip
                }
            } else if (health < alertThreshold) {
                // Position is at risk — emit warning for off-chain monitoring
                emit PositionAtRisk(user, health);
            }
        }
    }

    // ─── Admin Functions ─────────────────────────────────────────────────────────

    function setAlertThreshold(uint256 _threshold) external onlyOwner {
        require(_threshold > lendingProtocol.LIQUIDATION_THRESHOLD(), "Must be above liquidation threshold");
        alertThreshold = _threshold;
        emit AlertThresholdUpdated(_threshold);
    }

    function setLendingProtocol(address _protocol) external onlyOwner {
        lendingProtocol = ILendingProtocol(_protocol);
        emit LendingProtocolUpdated(_protocol);
    }

    // ─── View Functions ──────────────────────────────────────────────────────────

    function getLiquidationHistory() external view returns (LiquidationRecord[] memory) {
        return liquidationHistory;
    }

    function getLiquidationCount() external view returns (uint256) {
        return liquidationHistory.length;
    }

    function getStats() external view returns (
        uint256 _totalLiquidations,
        uint256 _totalEventsFired,
        uint256 _lastEventBlock,
        uint256 _alertThreshold
    ) {
        return (totalLiquidations, totalEventsFired, lastEventBlock, alertThreshold);
    }
}
