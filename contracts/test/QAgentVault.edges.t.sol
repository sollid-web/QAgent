// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {QAgentVault} from "../src/QAgentVault.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Every refusal path of QAgentVault: bad inputs, the dry-run check(), and line edge cases.
contract QAgentVaultEdgesTest is Test {
    MockUSD8 token;
    QAgentVault vault;
    address owner = makeAddr("owner");
    address agent = makeAddr("agent");
    address payee = makeAddr("payee");
    address merchant = makeAddr("merchant");
    address issuer;
    uint256 issuerKey;
    bytes32 constant NAME = keccak256("PAYEE LTD");
    uint256 constant ONE = 1e6;

    function setUp() public {
        vm.warp(1_765_000_000);
        (issuer, issuerKey) = makeAddrAndKey("rider");
        token = new MockUSD8();
        vault = new QAgentVault(
            IERC20(address(token)),
            owner,
            QAgentVault.Policy({
                maxPerPayment: uint128(500 * ONE),
                dailyCap: uint128(300 * ONE),
                approvalThreshold: uint128(100 * ONE)
            }),
            "https://qagent-testnet.vercel.app",
            "qagent-testnet.vercel.app"
        );
        token.mint(address(vault), 1_000 * ONE);
        vm.startPrank(owner);
        vault.setAgent(agent, true);
        vault.setPayee(payee, NAME, uint128(60 * ONE), true);
        vm.stopPrank();
    }

    // ── constructor and inputs ─────────────────────────────

    function test_constructorRejectsZero() public {
        QAgentVault.Policy memory p;
        vm.expectRevert(QAgentVault.ZeroAddress.selector);
        new QAgentVault(
            IERC20(address(0)), owner, p, "https://qagent-testnet.vercel.app", "qagent-testnet.vercel.app"
        );
        vm.expectRevert(QAgentVault.ZeroAddress.selector);
        new QAgentVault(
            IERC20(address(token)),
            address(0),
            p,
            "https://qagent-testnet.vercel.app",
            "qagent-testnet.vercel.app"
        );
    }

    function test_zeroInputsRejected() public {
        vm.expectRevert(QAgentVault.ZeroAmount.selector);
        vault.deposit(0);
        vm.expectRevert(QAgentVault.ZeroAmount.selector);
        vault.depositWithAuthorization(address(1), 0, 0, 0, 0, 0, 0, 0);
        vm.startPrank(owner);
        vm.expectRevert(QAgentVault.ZeroAddress.selector);
        vault.withdraw(address(0), 1);
        vm.expectRevert(QAgentVault.ZeroAddress.selector);
        vault.setAgent(address(0), true);
        vm.expectRevert(QAgentVault.ZeroAddress.selector);
        vault.setPayee(address(0), NAME, 0, true);
        vm.expectRevert(QAgentVault.ZeroAddress.selector);
        vault.setMerchant(address(0), true);
        vm.expectRevert(QAgentVault.ZeroAddress.selector);
        vault.setIssuer(address(0), true);
        vm.stopPrank();
        vm.prank(agent);
        vm.expectRevert(QAgentVault.ZeroAmount.selector);
        vault.pay(payee, NAME, 0, "z");
    }

    function test_onlyOwnerAdmin() public {
        vm.startPrank(agent);
        vm.expectRevert(QAgentVault.NotOwner.selector);
        vault.withdraw(agent, 1);
        vm.expectRevert(QAgentVault.NotOwner.selector);
        vault.setPaused(true);
        vm.expectRevert(QAgentVault.NotOwner.selector);
        vault.setLinePolicy(QAgentVault.LinePolicy(1, 1, 1));
        vm.expectRevert(QAgentVault.NotOwner.selector);
        vault.proposeOwner(agent);
        vm.stopPrank();
    }

    function test_depositPullsTokens() public {
        token.mint(address(this), 5 * ONE);
        token.approve(address(vault), 5 * ONE);
        vault.deposit(5 * ONE);
        assertEq(token.balanceOf(address(vault)), 1_005 * ONE);
    }

    // ── check() mirrors pay() ──────────────────────────────

    function _check(address p, bytes32 n, uint256 a, bytes32 r)
        internal
        view
        returns (bool ok, string memory why)
    {
        (ok,, why) = vault.check(p, n, a, r);
    }

    function test_checkReasons() public {
        string memory why;
        bool ok;
        (ok, why) = _check(payee, NAME, 0, "r");
        assertEq(why, "zero amount");
        (ok, why) = _check(payee, keccak256("OTHER"), ONE, "r");
        assertEq(why, "payee name mismatch");
        (ok, why) = _check(payee, NAME, 501 * ONE, "r");
        assertEq(why, "over per-payment cap");
        (ok, why) = _check(payee, NAME, 61 * ONE, "r");
        assertEq(why, "over payee daily cap");

        vm.prank(agent);
        vault.pay(payee, NAME, 10 * ONE, "used");
        (ok, why) = _check(payee, NAME, ONE, "used");
        assertEq(why, "invoice already paid");

        // daily cap: register a second payee without its own cap and fill the day
        address p2 = makeAddr("p2");
        vm.prank(owner);
        vault.setPayee(p2, NAME, 0, true);
        vm.startPrank(agent);
        vault.pay(p2, NAME, 100 * ONE, "d1");
        vault.pay(p2, NAME, 100 * ONE, "d2");
        vm.stopPrank();
        (ok, why) = _check(p2, NAME, 91 * ONE, "d3");
        assertEq(why, "over daily cap");

        // free balance: reserve almost everything
        vm.prank(owner);
        vault.openLine(merchant, issuer, uint128(785 * ONE), uint64(block.timestamp + 1 days));
        (ok, why) = _check(p2, NAME, 10 * ONE, "f");
        assertEq(why, "insufficient free balance");
        assertFalse(ok);

        vm.prank(owner);
        vault.setPaused(true);
        (ok, why) = _check(payee, NAME, ONE, "r");
        assertEq(why, "paused");
    }

    function test_approveRefusesRemovedPayee() public {
        vm.prank(agent);
        vault.pay(payee, NAME, 200 * ONE, "big");
        vm.startPrank(owner);
        vault.setPayee(payee, NAME, 0, false);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.UnknownPayee.selector, payee));
        vault.approve(0);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.NotPending.selector, 5));
        vault.approve(5);
        vm.stopPrank();
    }

    // ── lines ──────────────────────────────────────────────

    function test_openLineRefusals() public {
        uint64 soon = uint64(block.timestamp + 1 days);
        vm.startPrank(owner);
        vm.expectRevert(QAgentVault.ZeroAddress.selector);
        vault.openLine(address(0), issuer, 1, soon);
        vm.expectRevert(QAgentVault.ZeroAddress.selector);
        vault.openLine(merchant, address(0), 1, soon);
        vm.expectRevert(QAgentVault.ZeroAmount.selector);
        vault.openLine(merchant, issuer, 0, soon);
        vm.expectRevert(QAgentVault.BadExpiry.selector);
        vault.openLine(merchant, issuer, 1, uint64(block.timestamp));
        vm.expectRevert(
            abi.encodeWithSelector(QAgentVault.InsufficientFree.selector, 1_001 * ONE, 1_000 * ONE)
        );
        vault.openLine(merchant, issuer, uint128(1_001 * ONE), soon);
        vault.openLine(merchant, issuer, uint128(ONE), soon);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.LineActive.selector, merchant));
        vault.openLine(merchant, issuer, uint128(ONE), soon);
        vm.stopPrank();
    }

    function test_extendAndCloseRefusals() public {
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.LineNotOpen.selector, merchant));
        vault.extendLine(merchant, 2, uint64(block.timestamp + 2 days));
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.LineNotOpen.selector, merchant));
        vault.closeLine(merchant);
        vault.openLine(merchant, issuer, uint128(10 * ONE), uint64(block.timestamp + 1 days));
        vault.extendLine(merchant, uint128(10 * ONE), uint64(block.timestamp + 2 days)); // longer only, no new money
        assertEq(vault.reserved(), 10 * ONE);
        vm.warp(block.timestamp + 2 days + 1);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.LineExpired.selector, merchant));
        vault.extendLine(merchant, uint128(20 * ONE), uint64(block.timestamp + 3 days));
        vm.stopPrank();
    }

    function test_redeemRefusals() public {
        QAgentVault.Voucher memory v = QAgentVault.Voucher({
            merchant: merchant,
            amount: ONE,
            voucherId: "a",
            issuedAt: 0,
            lineId: 1,
            validAfter: 0,
            validBefore: type(uint64).max
        });
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.LineNotOpen.selector, merchant));
        vault.redeem(v, "");
        vm.prank(owner);
        vault.openLine(merchant, issuer, uint128(10 * ONE), uint64(block.timestamp + 1 days));
        v.amount = 0;
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(issuerKey, vault.voucherDigest(v));
        vm.expectRevert(QAgentVault.ZeroAmount.selector);
        vault.redeem(v, abi.encodePacked(r, s, vv));
    }
}
