// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IPriceOracle {
    function getPrice(address token) external view returns (uint256);
}

/**
 * @title MockLendingProtocol
 * @notice Simplified lending protocol where users open leveraged positions.
 *         Health Factor = (collateralValue * 100) / debt
 *         Positions become liquidatable when health factor < LIQUIDATION_THRESHOLD (150)
 */
contract MockLendingProtocol {
    struct Position {
        uint256 collateral;       // collateral amount (in token units, 18 decimals)
        uint256 debt;             // debt in USD (scaled by 1e18)
        address collateralToken;  // token used as collateral
        bool active;
        uint256 openedAt;
    }

    IPriceOracle public oracle;
    address public guardian;

    // Health factor thresholds (as percentage, e.g. 150 = 150%)
    uint256 public constant LIQUIDATION_THRESHOLD = 150;
    uint256 public constant HEALTHY_THRESHOLD     = 200;
    uint256 public constant LIQUIDATION_BONUS     = 5; // 5% bonus to liquidator

    mapping(address => Position) public positions;
    address[] public activeUsers;

    event PositionOpened(address indexed user, address collateralToken, uint256 collateral, uint256 debt);
    event PositionClosed(address indexed user);
    event PositionLiquidated(address indexed user, address indexed liquidator, uint256 healthFactor, uint256 collateral, uint256 debt);
    event GuardianUpdated(address indexed newGuardian);
    event HealthAlert(address indexed user, uint256 healthFactor);

    modifier onlyGuardianOrOwner() {
        require(msg.sender == guardian || msg.sender == address(this), "Unauthorized");
        _;
    }

    constructor(address _oracle) {
        oracle = IPriceOracle(_oracle);
    }

    function setGuardian(address _guardian) external {
        require(guardian == address(0) || msg.sender == guardian, "Not authorized");
        guardian = _guardian;
        emit GuardianUpdated(_guardian);
    }

    /// @notice Open a new leveraged position
    function openPosition(
        address collateralToken,
        uint256 collateralAmount,
        uint256 debtUsd
    ) external {
        require(!positions[msg.sender].active, "Position already open");
        require(collateralAmount > 0 && debtUsd > 0, "Invalid amounts");

        uint256 tokenPrice = oracle.getPrice(collateralToken);
        require(tokenPrice > 0, "Unknown token");

        uint256 collateralValue = (collateralAmount * tokenPrice) / 1e18;
        uint256 initialHealth = (collateralValue * 100) / debtUsd;
        require(initialHealth >= HEALTHY_THRESHOLD, "Insufficient collateral");

        positions[msg.sender] = Position({
            collateral: collateralAmount,
            debt: debtUsd,
            collateralToken: collateralToken,
            active: true,
            openedAt: block.timestamp
        });

        activeUsers.push(msg.sender);
        emit PositionOpened(msg.sender, collateralToken, collateralAmount, debtUsd);
    }

    /// @notice Add more collateral to improve health factor
    function addCollateral(uint256 amount) external {
        require(positions[msg.sender].active, "No active position");
        positions[msg.sender].collateral += amount;
    }

    /// @notice Close own position if healthy
    function closePosition() external {
        require(positions[msg.sender].active, "No active position");
        uint256 health = getHealthFactor(msg.sender);
        require(health >= LIQUIDATION_THRESHOLD, "Position underwater — pay debt first");
        _removeUser(msg.sender);
        emit PositionClosed(msg.sender);
    }

    /// @notice Liquidate an underwater position
    /// @dev Called by LiquidationGuardian._onEvent() or any external liquidator
    function liquidate(address user) external {
        require(positions[user].active, "No active position");
        uint256 health = getHealthFactor(user);
        require(health < LIQUIDATION_THRESHOLD, "Position is healthy");

        Position memory pos = positions[user];
        _removeUser(user);

        emit PositionLiquidated(user, msg.sender, health, pos.collateral, pos.debt);
    }

    // ─── View Functions ─────────────────────────────────────────────────────────

    /// @notice Returns health factor as percentage (e.g. 150 = 150%)
    function getHealthFactor(address user) public view returns (uint256) {
        Position memory pos = positions[user];
        if (!pos.active || pos.debt == 0) return type(uint256).max;
        uint256 tokenPrice = oracle.getPrice(pos.collateralToken);
        if (tokenPrice == 0) return 0;
        uint256 collateralValue = (pos.collateral * tokenPrice) / 1e18;
        return (collateralValue * 100) / pos.debt;
    }

    function getActiveUsers() external view returns (address[] memory) {
        uint256 count = 0;
        for (uint256 i = 0; i < activeUsers.length; i++) {
            if (positions[activeUsers[i]].active) count++;
        }
        address[] memory users = new address[](count);
        uint256 idx = 0;
        for (uint256 i = 0; i < activeUsers.length; i++) {
            if (positions[activeUsers[i]].active) {
                users[idx++] = activeUsers[i];
            }
        }
        return users;
    }

    function getUserCount() external view returns (uint256) {
        uint256 count = 0;
        for (uint256 i = 0; i < activeUsers.length; i++) {
            if (positions[activeUsers[i]].active) count++;
        }
        return count;
    }

    // ─── Internal ────────────────────────────────────────────────────────────────

    function _removeUser(address user) internal {
        positions[user].active = false;
        for (uint256 i = 0; i < activeUsers.length; i++) {
            if (activeUsers[i] == user) {
                activeUsers[i] = activeUsers[activeUsers.length - 1];
                activeUsers.pop();
                break;
            }
        }
    }
}
