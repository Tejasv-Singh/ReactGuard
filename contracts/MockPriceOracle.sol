// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title MockPriceOracle
 * @notice Simulates a price oracle that emits PriceUpdated events.
 *         The LiquidationGuardian subscribes to these events via Somnia Reactivity.
 */
contract MockPriceOracle {
    mapping(address => uint256) public prices;
    address public owner;

    event PriceUpdated(address indexed token, uint256 newPrice, uint256 oldPrice);
    event OwnershipTransferred(address indexed previous, address indexed newOwner);

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    /// @notice Update price for a token — triggers Somnia Reactivity
    function setPrice(address token, uint256 price) external onlyOwner {
        require(price > 0, "Price must be > 0");
        uint256 oldPrice = prices[token];
        prices[token] = price;
        emit PriceUpdated(token, price, oldPrice);
    }

    /// @notice Batch update prices for multiple tokens
    function setPrices(address[] calldata tokens, uint256[] calldata newPrices) external onlyOwner {
        require(tokens.length == newPrices.length, "Length mismatch");
        for (uint256 i = 0; i < tokens.length; i++) {
            require(newPrices[i] > 0, "Price must be > 0");
            uint256 oldPrice = prices[tokens[i]];
            prices[tokens[i]] = newPrices[i];
            emit PriceUpdated(tokens[i], newPrices[i], oldPrice);
        }
    }

    function getPrice(address token) external view returns (uint256) {
        return prices[token];
    }

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "Zero address");
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }
}
