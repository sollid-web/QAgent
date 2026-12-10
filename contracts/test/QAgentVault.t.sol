// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {QAgentVault} from "../src/QAgentVault.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

contract QAgentVaultTest is Test {
    MockUSD8 token;
    QAgentVault vault;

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
        vm.expectRevert(QAgentVault.NotAgent.selector);
        vault.pay(supplier, SUPPLIER_NAME, ONE, "INV-1");
    }

    function test_unknownPayeeRefused() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.UnknownPayee.selector, stranger));
        vault.pay(stranger, SUPPLIER_NAME, ONE, "INV-1");
    }

    function test_nameMismatchRefused() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.PayeeNameMismatch.selector, supplier));
        vault.pay(supplier, keccak256("Adebayo Food Ltd"), ONE, "INV-1");
    }

    function test_duplicateInvoiceRefused() public {
        vm.startPrank(agent);
        vault.pay(supplier, SUPPLIER_NAME, ONE, "INV-1");
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.RefAlreadyUsed.selector, bytes32("INV-1")));
        vault.pay(supplier, SUPPLIER_NAME, ONE, "INV-1");
        vm.stopPrank();
    }

    function test_perPaymentCap() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverPerPaymentCap.selector, 501 * ONE, 500 * ONE));
        vault.pay(supplier, SUPPLIER_NAME, 501 * ONE, "INV-1");
    }

    function test_dailyCapThenResetsNextDay() public {
        vm.startPrank(agent);
        vault.pay(supplier, SUPPLIER_NAME, 100 * ONE, "A");
        vault.pay(supplier, SUPPLIER_NAME, 100 * ONE, "B");
        vault.pay(supplier, SUPPLIER_NAME, 100 * ONE, "C");
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverDailyCap.selector, 301 * ONE, 300 * ONE));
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
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverPayeeDailyCap.selector, 51 * ONE, 50 * ONE));
        vault.pay(supplier, SUPPLIER_NAME, ONE, "B");
        vm.stopPrank();
    }

    function test_pauseStopsAgent() public {
        vm.prank(owner);
        vault.setPaused(true);
        vm.prank(agent);
        vm.expectRevert(QAgentVault.Paused.selector);
        vault.pay(supplier, SUPPLIER_NAME, ONE, "INV-1");
    }

    function test_largePaymentWaitsForApproval() public {
        vm.prank(agent);
        uint256 id = vault.pay(supplier, SUPPLIER_NAME, 250 * ONE, "BIG");
        assertEq(id, 1);
        assertEq(token.balanceOf(supplier), 0);

        vm.prank(agent);
        vm.expectRevert(QAgentVault.NotOwner.selector);
        vault.approve(0);

        vm.prank(owner);
        vault.approve(0);
        assertEq(token.balanceOf(supplier), 250 * ONE);
        assertEq(uint8(vault.getRequest(0).status), uint8(QAgentVault.RequestStatus.Approved));

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.NotPending.selector, 0));
        vault.approve(0);
    }

    function test_approvalRejectsChangedPayeeName() public {
        vm.prank(agent);
        vault.pay(supplier, SUPPLIER_NAME, 250 * ONE, "NAME-CHANGE");

        bytes32 changedName = keccak256("Adebayo Foods New Account");
        vm.prank(owner);
        vault.setPayee(supplier, changedName, 0, true);

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.PayeeNameMismatch.selector, supplier));
        vault.approve(0);
        assertEq(token.balanceOf(supplier), 0);
    }

    function test_approvalRechecksCurrentPerPaymentCap() public {
        vm.prank(agent);
        vault.pay(supplier, SUPPLIER_NAME, 250 * ONE, "LOWERED-CAP");

        vm.prank(owner);
        vault.setPolicy(
            QAgentVault.Policy({
                maxPerPayment: uint128(200 * ONE),
                dailyCap: uint128(300 * ONE),
                approvalThreshold: uint128(100 * ONE)
            })
        );

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverPerPaymentCap.selector, 250 * ONE, 200 * ONE));
        vault.approve(0);
        assertEq(token.balanceOf(supplier), 0);
    }

    function test_rejectedRequestPaysNothing() public {
        vm.prank(agent);
        vault.pay(supplier, SUPPLIER_NAME, 250 * ONE, "BIG");
        vm.prank(owner);
        vault.reject(0);
        assertEq(token.balanceOf(supplier), 0);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.RefAlreadyUsed.selector, bytes32("BIG")));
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

    function _lineId(address m) internal view returns (uint64 id) {
        (,,,, id,) = vault.lines(m);
    }

    function _voucher(uint256 amount, bytes32 id)
        internal
        view
        returns (QAgentVault.Voucher memory v, bytes memory sig)
    {
        v = QAgentVault.Voucher({
            merchant: merchant,
            amount: amount,
            voucherId: id,
            issuedAt: uint64(block.timestamp),
            lineId: _lineId(merchant),
            validAfter: 0,
            validBefore: type(uint64).max
        });
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(issuerKey, vault.voucherDigest(v));
        sig = abi.encodePacked(r, s, vv);
    }

    function test_lineReservesFunds() public {
        _openLine(uint128(600 * ONE));
        assertEq(vault.reserved(), 600 * ONE);
        assertEq(vault.free(), 400 * ONE);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.InsufficientFree.selector, 401 * ONE, 400 * ONE));
        vault.withdraw(owner, 401 * ONE);
    }

    function test_agentCannotSpendReserved() public {
        _openLine(uint128(950 * ONE));
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.InsufficientFree.selector, 60 * ONE, 50 * ONE));
        vault.pay(supplier, SUPPLIER_NAME, 60 * ONE, "A");
    }

    function test_redeemByRelayer() public {
        _openLine(uint128(100 * ONE));
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(30 * ONE, "v1");
        vm.prank(relayer);
        vault.redeem(v, sig);
        assertEq(token.balanceOf(merchant), 30 * ONE);
        assertEq(vault.reserved(), 70 * ONE);
    }

    function test_voucherCannotBeRedeemedTwice() public {
        _openLine(uint128(100 * ONE));
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(30 * ONE, "v1");
        vault.redeem(v, sig);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.VoucherAlreadyUsed.selector, bytes32("v1")));
        vault.redeem(v, sig);
    }

    function test_vouchersCannotOverdrawLine() public {
        _openLine(uint128(100 * ONE));
        (QAgentVault.Voucher memory a, bytes memory sa) = _voucher(70 * ONE, "a");
        (QAgentVault.Voucher memory b, bytes memory sb) = _voucher(40 * ONE, "b");
        vault.redeem(a, sa);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverLine.selector, 110 * ONE, 100 * ONE));
        vault.redeem(b, sb);
    }

    function test_wrongIssuerRefused() public {
        _openLine(uint128(100 * ONE));
        (, uint256 otherKey) = makeAddrAndKey("thief");
        QAgentVault.Voucher memory v = QAgentVault.Voucher({
            merchant: merchant,
            amount: ONE,
            voucherId: "x",
            issuedAt: 1,
            lineId: _lineId(merchant),
            validAfter: 0,
            validBefore: type(uint64).max
        });
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(otherKey, vault.voucherDigest(v));
        vm.expectRevert();
        vault.redeem(v, abi.encodePacked(r, s, vv));
    }

    function test_tamperedAmountRefused() public {
        _openLine(uint128(100 * ONE));
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(10 * ONE, "v1");
        v.amount = 90 * ONE;
        vm.expectRevert();
        vault.redeem(v, sig);
    }

    function test_pauseDoesNotBlockVouchers() public {
        _openLine(uint128(100 * ONE));
        vm.prank(owner);
        vault.setPaused(true);
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(30 * ONE, "v1");
        vault.redeem(v, sig);
        assertEq(token.balanceOf(merchant), 30 * ONE);
    }

    function test_lineCannotShrinkOrCloseEarly() public {
        _openLine(uint128(100 * ONE));
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.LineActive.selector, merchant));
        vault.closeLine(merchant);
        vm.expectRevert(QAgentVault.LineCannotShrink.selector);
        vault.extendLine(merchant, uint128(50 * ONE), uint64(block.timestamp + 7 days));
        vault.extendLine(merchant, uint128(150 * ONE), uint64(block.timestamp + 8 days));
        vm.stopPrank();
        assertEq(vault.reserved(), 150 * ONE);
    }

    function test_expiredLineClosesAndReleases() public {
        _openLine(uint128(100 * ONE));
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(30 * ONE, "v1");
        vault.redeem(v, sig);
        vm.warp(block.timestamp + 7 days + 1);
        (QAgentVault.Voucher memory late, bytes memory lsig) = _voucher(10 * ONE, "v2");
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.LineExpired.selector, merchant));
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
            (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(amt, bytes32(i + 1));
            try vault.redeem(v, sig) {
                paid += amt;
            } catch {}
        }
        assertLe(paid, 100 * ONE);
        assertEq(token.balanceOf(merchant), paid);
        assertEq(vault.reserved(), 100 * ONE - paid);
    }

    // ─── review fixes ───────────────────────────────────────────────────

    function test_oldVoucherCannotDrainNewLine() public {
        _openLine(uint128(100 * ONE));
        (QAgentVault.Voucher memory old, bytes memory oldSig) = _voucher(30 * ONE, "old");
        vm.warp(block.timestamp + 7 days + 1);
        vault.closeLine(merchant);
        _openLine(uint128(50 * ONE));
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.WrongLine.selector, uint64(1), uint64(2)));
        vault.redeem(old, oldSig);
        assertEq(token.balanceOf(merchant), 0);
    }

    function test_lineCannotPayTheVaultOrToken() public {
        vm.startPrank(owner);
        vm.expectRevert(QAgentVault.BadMerchant.selector);
        vault.openLine(address(vault), issuer, uint128(ONE), uint64(block.timestamp + 1 days));
        vm.expectRevert(QAgentVault.BadMerchant.selector);
        vault.openLine(address(token), issuer, uint128(ONE), uint64(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function test_twoStepOwnership() public {
        address next = makeAddr("next");
        vm.prank(owner);
        vault.proposeOwner(next);
        assertEq(vault.owner(), owner); // nothing changes yet
        vm.prank(stranger);
        vm.expectRevert(QAgentVault.NotPendingOwner.selector);
        vault.acceptOwner();
        vm.prank(next);
        vault.acceptOwner();
        assertEq(vault.owner(), next);
        assertEq(vault.pendingOwner(), address(0));
    }

    function test_approvalLapsesAfterTtl() public {
        vm.prank(agent);
        vault.pay(supplier, SUPPLIER_NAME, 250 * ONE, "BIG");
        vm.warp(block.timestamp + 7 days + 1);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.RequestExpired.selector, 0));
        vault.approve(0);
        vm.prank(owner);
        vault.reject(0); // can still be cleaned up
    }

    function test_anyoneCanCloseAnEndedLine() public {
        _openLine(uint128(100 * ONE));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.LineActive.selector, merchant));
        vault.closeLine(merchant);
        vm.warp(block.timestamp + 7 days + 1);
        vm.prank(stranger);
        vault.closeLine(merchant);
        assertEq(vault.reserved(), 0);
        assertEq(token.balanceOf(stranger), 0); // the money went back to the vault, not to the caller
        assertEq(vault.free(), 1_000 * ONE);
    }

    // ─── the agent as line manager ──────────────────────────────────────

    function _allowAgentLines() internal {
        vm.startPrank(owner);
        vault.setLinePolicy(
            QAgentVault.LinePolicy({
                maxPerLine: uint128(50 * ONE), maxAgentReserved: uint128(80 * ONE), maxDuration: 3 days
            })
        );
        vault.setMerchant(merchant, true);
        vault.setIssuer(issuer, true);
        vm.stopPrank();
    }

    function test_agentCannotOpenLinesByDefault() public {
        vm.startPrank(owner);
        vault.setMerchant(merchant, true);
        vault.setIssuer(issuer, true);
        vm.stopPrank();
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverAgentLineLimit.selector, 10 * ONE, 0));
        vault.openLine(merchant, issuer, uint128(10 * ONE), uint64(block.timestamp + 1 days));
    }

    function test_agentOpensLineWithinPolicy() public {
        _allowAgentLines();
        vm.prank(agent);
        uint64 id = vault.openLine(merchant, issuer, uint128(40 * ONE), uint64(block.timestamp + 2 days));
        assertEq(id, 1);
        assertEq(vault.agentReserved(), 40 * ONE);
        assertEq(vault.reserved(), 40 * ONE);
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(15 * ONE, "a");
        vault.redeem(v, sig);
        assertEq(vault.agentReserved(), 25 * ONE);
        assertEq(token.balanceOf(merchant), 15 * ONE);
    }

    function test_agentLineRules() public {
        _allowAgentLines();
        address other = makeAddr("other-shop");
        uint64 soon = uint64(block.timestamp + 1 days);
        vm.startPrank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.MerchantNotApproved.selector, other));
        vault.openLine(other, issuer, uint128(ONE), soon);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.IssuerNotApproved.selector, stranger));
        vault.openLine(merchant, stranger, uint128(ONE), soon);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverAgentLineLimit.selector, 51 * ONE, 50 * ONE));
        vault.openLine(merchant, issuer, uint128(51 * ONE), soon);
        vm.expectRevert(
            abi.encodeWithSelector(
                QAgentVault.LineTooLong.selector,
                uint64(block.timestamp + 4 days),
                uint64(block.timestamp + 3 days)
            )
        );
        vault.openLine(merchant, issuer, uint128(ONE), uint64(block.timestamp + 4 days));
        vm.stopPrank();
    }

    function test_agentReserveBudgetAcrossLines() public {
        _allowAgentLines();
        address shop2 = makeAddr("shop-2");
        vm.prank(owner);
        vault.setMerchant(shop2, true);
        uint64 end = uint64(block.timestamp + 2 days);
        vm.startPrank(agent);
        vault.openLine(merchant, issuer, uint128(50 * ONE), end);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverAgentReserve.selector, 90 * ONE, 80 * ONE));
        vault.openLine(shop2, issuer, uint128(40 * ONE), end);
        vault.openLine(shop2, issuer, uint128(30 * ONE), end);
        vm.stopPrank();
        assertEq(vault.agentReserved(), 80 * ONE);
    }

    function test_agentTopsUpOnlyItsOwnLines() public {
        _allowAgentLines();
        _openLine(uint128(20 * ONE)); // owner's line
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.NotAgentLine.selector, merchant));
        vault.extendLine(merchant, uint128(30 * ONE), uint64(block.timestamp + 7 days));

        address shop2 = makeAddr("shop-2");
        vm.prank(owner);
        vault.setMerchant(shop2, true);
        vm.startPrank(agent);
        vault.openLine(shop2, issuer, uint128(20 * ONE), uint64(block.timestamp + 1 days));
        vault.extendLine(shop2, uint128(45 * ONE), uint64(block.timestamp + 2 days));
        vm.stopPrank();
        assertEq(vault.agentReserved(), 45 * ONE);
        assertEq(vault.reserved(), 65 * ONE);
    }

    function test_pauseStopsAgentLinesButNotRedemption() public {
        _allowAgentLines();
        vm.prank(agent);
        vault.openLine(merchant, issuer, uint128(40 * ONE), uint64(block.timestamp + 2 days));
        vm.prank(owner);
        vault.setPaused(true);
        vm.prank(agent);
        vm.expectRevert(QAgentVault.Paused.selector);
        vault.extendLine(merchant, uint128(45 * ONE), uint64(block.timestamp + 2 days));
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(10 * ONE, "p");
        vault.redeem(v, sig);
        assertEq(token.balanceOf(merchant), 10 * ONE);
    }

    function test_closingAgentLineReleasesAgentBudget() public {
        _allowAgentLines();
        vm.prank(agent);
        vault.openLine(merchant, issuer, uint128(40 * ONE), uint64(block.timestamp + 1 days));
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(10 * ONE, "c");
        vault.redeem(v, sig);
        vm.warp(block.timestamp + 1 days + 1);
        vault.closeLine(merchant);
        assertEq(vault.agentReserved(), 0);
        assertEq(vault.reserved(), 0);
    }

    function test_ownerTopUpTakesOverAgentLine() public {
        _allowAgentLines();
        vm.prank(agent);
        vault.openLine(merchant, issuer, uint128(40 * ONE), uint64(block.timestamp + 1 days));
        assertEq(vault.agentReserved(), 40 * ONE);
        vm.prank(owner);
        vault.extendLine(merchant, uint128(90 * ONE), uint64(block.timestamp + 1 days));
        assertEq(vault.agentReserved(), 0); // now the owner's line, outside the agent's budget
        assertEq(vault.reserved(), 90 * ONE);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.NotAgentLine.selector, merchant));
        vault.extendLine(merchant, uint128(95 * ONE), uint64(block.timestamp + 1 days));
    }

    function test_strangerCannotManageLines() public {
        vm.prank(stranger);
        vm.expectRevert(QAgentVault.NotAgent.selector);
        vault.openLine(merchant, issuer, uint128(ONE), uint64(block.timestamp + 1 days));
    }
}
