// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {StewardVault} from "../src/StewardVault.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

contract StewardVaultTest is Test {
    MockUSD8 token;
    StewardVault vault;

    address owner = makeAddr("owner");
    address agent = makeAddr("agent");
    address supplier = makeAddr("supplier");
    address stranger = makeAddr("stranger");
    address merchant = makeAddr("fuel-station");
    address relayer = makeAddr("relayer");
    address issuer;
    uint256 issuerKey;

    bytes32 constant SUPPLIER_NAME = keccak256("Adebayo Foods Ltd");
    uint256 constant ONE = 1e6; // 1 tUSD8

    function setUp() public {
        vm.warp(1_765_000_000);
        (issuer, issuerKey) = makeAddrAndKey("rider-phone");
        token = new MockUSD8();
        vault = new StewardVault(
            IERC20(address(token)),
            owner,
            StewardVault.Policy({maxPerPayment: uint128(500 * ONE), dailyCap: uint128(300 * ONE), approvalThreshold: uint128(100 * ONE)})
        );
        token.mint(address(vault), 1_000 * ONE);
        vm.startPrank(owner);
        vault.setAgent(agent, true);
        vault.setPayee(supplier, SUPPLIER_NAME, 0, true);
        vm.stopPrank();
    }

    // ─── agent payments ─────────────────────────────────────────────────

    function test_agentPaysRegisteredPayee() public {
        vm.prank(agent);
        uint256 id = vault.pay(supplier, SUPPLIER_NAME, 40 * ONE, "INV-1");
        assertEq(id, 0);
        assertEq(token.balanceOf(supplier), 40 * ONE);
        assertTrue(vault.refUsed("INV-1"));
    }

    function test_strangerCannotPay() public {
        vm.prank(stranger);
        vm.expectRevert(StewardVault.NotAgent.selector);
        vault.pay(supplier, SUPPLIER_NAME, ONE, "INV-1");
    }

    function test_unknownPayeeRefused() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(StewardVault.UnknownPayee.selector, stranger));
        vault.pay(stranger, SUPPLIER_NAME, ONE, "INV-1");
    }

    function test_nameMismatchRefused() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(StewardVault.PayeeNameMismatch.selector, supplier));
        vault.pay(supplier, keccak256("Adebayo Food Ltd"), ONE, "INV-1");
    }

    function test_duplicateInvoiceRefused() public {
        vm.startPrank(agent);
        vault.pay(supplier, SUPPLIER_NAME, ONE, "INV-1");
        vm.expectRevert(abi.encodeWithSelector(StewardVault.RefAlreadyUsed.selector, bytes32("INV-1")));
        vault.pay(supplier, SUPPLIER_NAME, ONE, "INV-1");
        vm.stopPrank();
    }

    function test_perPaymentCap() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(StewardVault.OverPerPaymentCap.selector, 501 * ONE, 500 * ONE));
        vault.pay(supplier, SUPPLIER_NAME, 501 * ONE, "INV-1");
    }

    function test_dailyCapThenResetsNextDay() public {
        vm.startPrank(agent);
        vault.pay(supplier, SUPPLIER_NAME, 100 * ONE, "A");
        vault.pay(supplier, SUPPLIER_NAME, 100 * ONE, "B");
        vault.pay(supplier, SUPPLIER_NAME, 100 * ONE, "C");
        vm.expectRevert(abi.encodeWithSelector(StewardVault.OverDailyCap.selector, 301 * ONE, 300 * ONE));
        vault.pay(supplier, SUPPLIER_NAME, ONE, "D");
        vm.warp(block.timestamp + 1 days);
        vault.pay(supplier, SUPPLIER_NAME, ONE, "D");
        vm.stopPrank();
    }

    function test_payeeDailyCap() public {
        vm.prank(owner);
        vault.setPayee(supplier, SUPPLIER_NAME, uint128(50 * ONE), true);
        vm.startPrank(agent);
        vault.pay(supplier, SUPPLIER_NAME, 50 * ONE, "A");
        vm.expectRevert(abi.encodeWithSelector(StewardVault.OverPayeeDailyCap.selector, 51 * ONE, 50 * ONE));
        vault.pay(supplier, SUPPLIER_NAME, ONE, "B");
        vm.stopPrank();
    }

    function test_pauseStopsAgent() public {
        vm.prank(owner);
        vault.setPaused(true);
        vm.prank(agent);
        vm.expectRevert(StewardVault.Paused.selector);
        vault.pay(supplier, SUPPLIER_NAME, ONE, "INV-1");
    }

    function test_largePaymentWaitsForApproval() public {
        vm.prank(agent);
        uint256 id = vault.pay(supplier, SUPPLIER_NAME, 250 * ONE, "BIG");
        assertEq(id, 1);
        assertEq(token.balanceOf(supplier), 0);

        vm.prank(agent);
        vm.expectRevert(StewardVault.NotOwner.selector);
        vault.approve(0);

        vm.prank(owner);
        vault.approve(0);
        assertEq(token.balanceOf(supplier), 250 * ONE);
        assertEq(uint8(vault.getRequest(0).status), uint8(StewardVault.RequestStatus.Approved));

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(StewardVault.NotPending.selector, 0));
        vault.approve(0);
    }

    function test_rejectedRequestPaysNothing() public {
        vm.prank(agent);
        vault.pay(supplier, SUPPLIER_NAME, 250 * ONE, "BIG");
        vm.prank(owner);
        vault.reject(0);
        assertEq(token.balanceOf(supplier), 0);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(StewardVault.RefAlreadyUsed.selector, bytes32("BIG")));
        vault.pay(supplier, SUPPLIER_NAME, 250 * ONE, "BIG");
    }

    function test_checkDryRunMatchesPay() public view {
        (bool ok, bool needs, string memory why) = vault.check(supplier, SUPPLIER_NAME, 40 * ONE, "X");
        assertTrue(ok);
        assertFalse(needs);
        assertEq(why, "ok");
        (ok,, why) = vault.check(stranger, SUPPLIER_NAME, ONE, "X");
        assertFalse(ok);
        assertEq(why, "unknown payee");
        (ok, needs,) = vault.check(supplier, SUPPLIER_NAME, 200 * ONE, "X");
        assertTrue(ok && needs);
    }

    // ─── voucher lines ──────────────────────────────────────────────────

    function _openLine(uint128 limit) internal {
        vm.prank(owner);
        vault.openLine(merchant, issuer, limit, uint64(block.timestamp + 7 days));
    }

    function _voucher(uint256 amount, bytes32 id) internal view returns (StewardVault.Voucher memory v, bytes memory sig) {
        v = StewardVault.Voucher({merchant: merchant, amount: amount, voucherId: id, issuedAt: uint64(block.timestamp)});
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(issuerKey, vault.voucherDigest(v));
        sig = abi.encodePacked(r, s, vv);
    }

    function test_lineReservesFunds() public {
        _openLine(uint128(600 * ONE));
        assertEq(vault.reserved(), 600 * ONE);
        assertEq(vault.free(), 400 * ONE);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(StewardVault.InsufficientFree.selector, 401 * ONE, 400 * ONE));
        vault.withdraw(owner, 401 * ONE);
    }

    function test_agentCannotSpendReserved() public {
        _openLine(uint128(950 * ONE));
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(StewardVault.InsufficientFree.selector, 60 * ONE, 50 * ONE));
        vault.pay(supplier, SUPPLIER_NAME, 60 * ONE, "A");
    }

    function test_redeemByRelayer() public {
        _openLine(uint128(100 * ONE));
        (StewardVault.Voucher memory v, bytes memory sig) = _voucher(30 * ONE, "v1");
        vm.prank(relayer);
        vault.redeem(v, sig);
        assertEq(token.balanceOf(merchant), 30 * ONE);
        assertEq(vault.reserved(), 70 * ONE);
    }

    function test_voucherCannotBeRedeemedTwice() public {
        _openLine(uint128(100 * ONE));
        (StewardVault.Voucher memory v, bytes memory sig) = _voucher(30 * ONE, "v1");
        vault.redeem(v, sig);
        vm.expectRevert(abi.encodeWithSelector(StewardVault.VoucherAlreadyUsed.selector, bytes32("v1")));
        vault.redeem(v, sig);
    }

    function test_vouchersCannotOverdrawLine() public {
        _openLine(uint128(100 * ONE));
        (StewardVault.Voucher memory a, bytes memory sa) = _voucher(70 * ONE, "a");
        (StewardVault.Voucher memory b, bytes memory sb) = _voucher(40 * ONE, "b");
        vault.redeem(a, sa);
        vm.expectRevert(abi.encodeWithSelector(StewardVault.OverLine.selector, 110 * ONE, 100 * ONE));
        vault.redeem(b, sb);
    }

    function test_wrongIssuerRefused() public {
        _openLine(uint128(100 * ONE));
        (, uint256 otherKey) = makeAddrAndKey("thief");
        StewardVault.Voucher memory v = StewardVault.Voucher({merchant: merchant, amount: ONE, voucherId: "x", issuedAt: 1});
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(otherKey, vault.voucherDigest(v));
        vm.expectRevert();
        vault.redeem(v, abi.encodePacked(r, s, vv));
    }

    function test_tamperedAmountRefused() public {
        _openLine(uint128(100 * ONE));
        (StewardVault.Voucher memory v, bytes memory sig) = _voucher(10 * ONE, "v1");
        v.amount = 90 * ONE;
        vm.expectRevert();
        vault.redeem(v, sig);
    }

    function test_pauseDoesNotBlockVouchers() public {
        _openLine(uint128(100 * ONE));
        vm.prank(owner);
        vault.setPaused(true);
        (StewardVault.Voucher memory v, bytes memory sig) = _voucher(30 * ONE, "v1");
        vault.redeem(v, sig);
        assertEq(token.balanceOf(merchant), 30 * ONE);
    }

    function test_lineCannotShrinkOrCloseEarly() public {
        _openLine(uint128(100 * ONE));
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(StewardVault.LineActive.selector, merchant));
        vault.closeLine(merchant);
        vm.expectRevert(StewardVault.LineCannotShrink.selector);
        vault.extendLine(merchant, uint128(50 * ONE), uint64(block.timestamp + 7 days));
        vault.extendLine(merchant, uint128(150 * ONE), uint64(block.timestamp + 8 days));
        vm.stopPrank();
        assertEq(vault.reserved(), 150 * ONE);
    }

    function test_expiredLineClosesAndReleases() public {
        _openLine(uint128(100 * ONE));
        (StewardVault.Voucher memory v, bytes memory sig) = _voucher(30 * ONE, "v1");
        vault.redeem(v, sig);
        vm.warp(block.timestamp + 7 days + 1);
        (StewardVault.Voucher memory late, bytes memory lsig) = _voucher(10 * ONE, "v2");
        vm.expectRevert(abi.encodeWithSelector(StewardVault.LineExpired.selector, merchant));
        vault.redeem(late, lsig);
        vm.prank(owner);
        vault.closeLine(merchant);
        assertEq(vault.reserved(), 0);
        assertEq(vault.free(), 970 * ONE);
    }

    // ─── gasless deposit ────────────────────────────────────────────────

    function test_depositWithAuthorization() public {
        (address funder, uint256 funderKey) = makeAddrAndKey("funder");
        token.mint(funder, 50 * ONE);
        Signing.Auth memory a = Signing.Auth({
            from: funder,
            to: address(vault),
            value: 50 * ONE,
            validAfter: 0,
            validBefore: block.timestamp + 1 hours,
            nonce: keccak256("dep-1")
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, funderKey, token.DOMAIN_SEPARATOR(), a);
        vm.prank(relayer);
        vault.depositWithAuthorization(funder, a.value, a.validAfter, a.validBefore, a.nonce, v, r, s);
        assertEq(token.balanceOf(address(vault)), 1_050 * ONE);
    }

    // ─── invariant-style fuzz: vouchers never pay more than the line ────

    function testFuzz_lineNeverOverpays(uint96[5] memory amounts) public {
        _openLine(uint128(100 * ONE));
        uint256 paid;
        for (uint256 i; i < amounts.length; i++) {
            uint256 amt = bound(amounts[i], 1, 60 * ONE);
            (StewardVault.Voucher memory v, bytes memory sig) = _voucher(amt, bytes32(i + 1));
            try vault.redeem(v, sig) {
                paid += amt;
            } catch {}
        }
        assertLe(paid, 100 * ONE);
        assertEq(token.balanceOf(merchant), paid);
        assertEq(vault.reserved(), 100 * ONE - paid);
    }
}
