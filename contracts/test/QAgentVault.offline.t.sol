// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {QAgentVault} from "../src/QAgentVault.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Phase 1 audit coverage: 6-decimal math, offline-signed agent payments (`payBySig`),
///         voucher time windows, issuer revocation, and store-and-forward batches.
contract QAgentVaultOfflineTest is Test {
    MockUSD8 token;
    QAgentVault vault;

    address owner = makeAddr("owner");
    address supplier = makeAddr("supplier");
    address other = makeAddr("other-supplier");
    address merchant = makeAddr("fuel-station");
    address relayer = makeAddr("relayer");
    address agent;
    uint256 agentKey;
    address issuer;
    uint256 issuerKey;

    bytes32 constant SUPPLIER_NAME = keccak256("Adebayo Foods Ltd");
    bytes32 constant OTHER_NAME = keccak256("Other Ltd");
    uint256 constant ONE = 1_000_000; // 1 tUSD8: 6 decimals, never 1e18
    uint64 constant T0 = 1_765_000_000;

    function setUp() public {
        vm.warp(T0);
        (agent, agentKey) = makeAddrAndKey("agent");
        (issuer, issuerKey) = makeAddrAndKey("rider-phone");
        token = new MockUSD8();
        vault = _newVault();
        token.mint(address(vault), 1_000 * ONE);
        vm.startPrank(owner);
        vault.setAgent(agent, true);
        vault.setPayee(supplier, SUPPLIER_NAME, uint128(150 * ONE), true);
        vault.setPayee(other, OTHER_NAME, 0, true);
        vm.stopPrank();
    }

    function _newVault() internal returns (QAgentVault) {
        return new QAgentVault(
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
    }

    // ─── helpers ─────────────────────────────────────────────────────────

    function _payment(address payee, bytes32 name, uint256 amount, bytes32 ref)
        internal
        view
        returns (QAgentVault.AgentPayment memory)
    {
        return QAgentVault.AgentPayment({
            payee: payee,
            nameHash: name,
            amount: amount,
            ref: ref,
            validAfter: uint64(block.timestamp - 1),
            validBefore: uint64(block.timestamp + 1 hours)
        });
    }

    function _signPayment(QAgentVault v, uint256 key, QAgentVault.AgentPayment memory p)
        internal
        view
        returns (bytes memory)
    {
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(key, v.agentPaymentDigest(p));
        return abi.encodePacked(r, s, vv);
    }

    function _openLine(uint128 limit) internal {
        vm.prank(owner);
        vault.openLine(merchant, issuer, limit, uint64(block.timestamp + 7 days));
    }

    function _voucher(uint256 amount, bytes32 id, uint64 validAfter, uint64 validBefore)
        internal
        view
        returns (QAgentVault.Voucher memory v, bytes memory sig)
    {
        (,,,, uint64 lineId,) = vault.lines(merchant);
        v = QAgentVault.Voucher({
            merchant: merchant,
            amount: amount,
            voucherId: id,
            issuedAt: uint64(block.timestamp),
            lineId: lineId,
            validAfter: validAfter,
            validBefore: validBefore
        });
        sig = _signVoucher(issuerKey, v);
    }

    function _voucher(uint256 amount, bytes32 id)
        internal
        view
        returns (QAgentVault.Voucher memory, bytes memory)
    {
        return _voucher(amount, id, uint64(block.timestamp - 1), uint64(block.timestamp + 1 days));
    }

    function _signVoucher(uint256 key, QAgentVault.Voucher memory v) internal view returns (bytes memory) {
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(key, vault.voucherDigest(v));
        return abi.encodePacked(r, s, vv);
    }

    // ─── 6-decimal math ──────────────────────────────────────────────────

    function test_tusd8UsesSixDecimals() public view {
        assertEq(token.decimals(), 6);
        assertEq(ONE, 10 ** token.decimals());
        assertEq(token.balanceOf(address(vault)), 1_000_000_000); // 1,000 tUSD8
    }

    function test_capsAreExactAtSixDecimals() public {
        vm.prank(owner);
        vault.setPolicy(
            QAgentVault.Policy({maxPerPayment: 2_500_000, dailyCap: 3_000_000, approvalThreshold: 2_500_000})
        ); // 2.5 / 3 / 2.5 tUSD8

        vm.startPrank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverPerPaymentCap.selector, 2_500_001, 2_500_000));
        vault.pay(other, OTHER_NAME, 2_500_001, "a"); // one base unit over

        vault.pay(other, OTHER_NAME, 2_500_000, "b"); // exactly the cap
        vault.pay(other, OTHER_NAME, 500_000, "c"); // 0.5 tUSD8 more hits the daily cap exactly
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverDailyCap.selector, 3_000_001, 3_000_000));
        vault.pay(other, OTHER_NAME, 1, "d"); // a single base unit is refused
        vm.stopPrank();

        assertEq(token.balanceOf(other), 3_000_000); // 3 tUSD8, not 3e18
    }

    function test_smallestUnitVoucher() public {
        _openLine(uint128(ONE));
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(1, "dust"); // 0.000001 tUSD8
        vault.redeem(v, sig);
        assertEq(token.balanceOf(merchant), 1);
        assertEq(vault.reserved(), ONE - 1);
    }

    // ─── payBySig: offline-signed agent payments ─────────────────────────

    function test_payBySig_relayerSettlesOfflinePayment() public {
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, 40 * ONE, "INV-1");
        bytes memory sig = _signPayment(vault, agentKey, p);

        // Signed with no network; submitted later by a relayer that holds the gas.
        vm.warp(block.timestamp + 30 minutes);
        vm.expectEmit(address(vault));
        emit QAgentVault.Paid(supplier, 40 * ONE, "INV-1", agent);
        vm.expectEmit(address(vault));
        emit QAgentVault.PaymentRelayed("INV-1", agent, relayer, 0);
        vm.prank(relayer);
        assertEq(vault.payBySig(p, sig), 0);

        assertEq(token.balanceOf(supplier), 40 * ONE);
        assertEq(token.balanceOf(relayer), 0);
        assertTrue(vault.refUsed("INV-1"));
    }

    function test_payBySig_replayRefused() public {
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, 10 * ONE, "INV-1");
        bytes memory sig = _signPayment(vault, agentKey, p);
        vault.payBySig(p, sig);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.RefAlreadyUsed.selector, bytes32("INV-1")));
        vault.payBySig(p, sig);
        assertEq(token.balanceOf(supplier), 10 * ONE);
    }

    function test_payBySig_sharesRefsWithPay() public {
        vm.prank(agent);
        vault.pay(supplier, SUPPLIER_NAME, ONE, "INV-1");
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, ONE, "INV-1");
        bytes memory sig = _signPayment(vault, agentKey, p);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.RefAlreadyUsed.selector, bytes32("INV-1")));
        vault.payBySig(p, sig);
    }

    function test_payBySig_expiredWindow() public {
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, ONE, "INV-1");
        bytes memory sig = _signPayment(vault, agentKey, p);
        vm.warp(p.validBefore - 1);
        uint256 snap = vm.snapshotState();
        vault.payBySig(p, sig); // last valid second
        vm.revertToState(snap);
        vm.warp(p.validBefore); // validBefore itself is already too late
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.Expired.selector, uint256(p.validBefore)));
        vault.payBySig(p, sig);
    }

    function test_payBySig_notYetValid() public {
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, ONE, "INV-1");
        p.validAfter = uint64(block.timestamp + 10 minutes);
        bytes memory sig = _signPayment(vault, agentKey, p);
        vm.warp(p.validAfter); // validAfter itself is still too early
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.NotYetValid.selector, uint256(p.validAfter)));
        vault.payBySig(p, sig);
        vm.warp(p.validAfter + 1);
        vault.payBySig(p, sig);
        assertEq(token.balanceOf(supplier), ONE);
    }

    function test_payBySig_nonAgentSignerRefused() public {
        (, uint256 strangerKey) = makeAddrAndKey("stranger");
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, ONE, "INV-1");
        bytes memory sig = _signPayment(vault, strangerKey, p);
        vm.expectRevert(QAgentVault.NotAgent.selector);
        vault.payBySig(p, sig);
    }

    function test_payBySig_tamperedFieldsRefused() public {
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, ONE, "INV-1");
        bytes memory sig = _signPayment(vault, agentKey, p);
        p.amount = 90 * ONE; // a relayer can't raise the amount...
        vm.expectRevert(QAgentVault.NotAgent.selector);
        vault.payBySig(p, sig);
        p.amount = ONE;
        p.validBefore += 1 days; // ...or stretch the window
        vm.expectRevert(QAgentVault.NotAgent.selector);
        vault.payBySig(p, sig);
    }

    function test_payBySig_signatureBoundToVault() public {
        QAgentVault second = _newVault();
        token.mint(address(second), 100 * ONE);
        vm.startPrank(owner);
        second.setAgent(agent, true);
        second.setPayee(supplier, SUPPLIER_NAME, 0, true);
        vm.stopPrank();

        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, ONE, "INV-1");
        bytes memory sig = _signPayment(vault, agentKey, p);
        vm.expectRevert(QAgentVault.NotAgent.selector); // EIP-712 domain includes the vault address
        second.payBySig(p, sig);
    }

    function test_payBySig_revokedAgentQueueDies() public {
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, ONE, "INV-1");
        bytes memory sig = _signPayment(vault, agentKey, p);
        vm.expectEmit(address(vault));
        emit QAgentVault.AgentSet(agent, false);
        vm.prank(owner);
        vault.setAgent(agent, false);
        vm.expectRevert(QAgentVault.NotAgent.selector);
        vault.payBySig(p, sig);
    }

    function test_payBySig_freezeStopsIt() public {
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, ONE, "INV-1");
        bytes memory sig = _signPayment(vault, agentKey, p);
        vm.prank(owner);
        vault.setPaused(true);
        vm.expectRevert(QAgentVault.Paused.selector);
        vault.payBySig(p, sig);
        vm.prank(owner);
        vault.setPaused(false);
        vault.payBySig(p, sig); // still valid once unfrozen, inside its window
        assertEq(token.balanceOf(supplier), ONE);
    }

    function test_payBySig_policyGuardrails() public {
        QAgentVault.AgentPayment memory p;
        bytes memory sig;

        p = _payment(makeAddr("unknown"), SUPPLIER_NAME, ONE, "a");
        sig = _signPayment(vault, agentKey, p);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.UnknownPayee.selector, p.payee));
        vault.payBySig(p, sig);

        p = _payment(supplier, keccak256("Adebayo Food Ltd"), ONE, "b");
        sig = _signPayment(vault, agentKey, p);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.PayeeNameMismatch.selector, supplier));
        vault.payBySig(p, sig);

        p = _payment(supplier, SUPPLIER_NAME, 501 * ONE, "c");
        sig = _signPayment(vault, agentKey, p);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverPerPaymentCap.selector, 501 * ONE, 500 * ONE));
        vault.payBySig(p, sig);

        // payee daily cap (150): 100 + 60
        p = _payment(supplier, SUPPLIER_NAME, 100 * ONE, "d");
        sig = _signPayment(vault, agentKey, p);
        vault.payBySig(p, sig);
        p = _payment(supplier, SUPPLIER_NAME, 60 * ONE, "e");
        sig = _signPayment(vault, agentKey, p);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverPayeeDailyCap.selector, 160 * ONE, 150 * ONE));
        vault.payBySig(p, sig);

        // vault daily cap (300): 100 + 100 + 100 + 1
        p = _payment(other, OTHER_NAME, 100 * ONE, "f");
        sig = _signPayment(vault, agentKey, p);
        vault.payBySig(p, sig);
        p = _payment(other, OTHER_NAME, 100 * ONE, "g");
        sig = _signPayment(vault, agentKey, p);
        vault.payBySig(p, sig);
        p = _payment(other, OTHER_NAME, ONE, "h");
        sig = _signPayment(vault, agentKey, p);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.OverDailyCap.selector, 301 * ONE, 300 * ONE));
        vault.payBySig(p, sig);

        assertEq(token.balanceOf(supplier) + token.balanceOf(other), 300 * ONE);
    }

    function test_payBySig_reservedMoneyUntouchable() public {
        _openLine(uint128(950 * ONE));
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, 60 * ONE, "a");
        bytes memory sig = _signPayment(vault, agentKey, p);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.InsufficientFree.selector, 60 * ONE, 50 * ONE));
        vault.payBySig(p, sig);
    }

    function test_payBySig_largePaymentWaitsForOwner() public {
        QAgentVault.AgentPayment memory p = _payment(other, OTHER_NAME, 200 * ONE, "BIG");
        bytes memory sig = _signPayment(vault, agentKey, p);
        vm.expectEmit(address(vault));
        emit QAgentVault.PaymentRelayed("BIG", agent, relayer, 1);
        vm.prank(relayer);
        assertEq(vault.payBySig(p, sig), 1);
        assertEq(token.balanceOf(other), 0);
        vm.prank(owner);
        vault.approve(0);
        assertEq(token.balanceOf(other), 200 * ONE);
    }

    // ─── voucher time windows ────────────────────────────────────────────

    function test_voucher_expiredWindow() public {
        _openLine(uint128(100 * ONE));
        uint64 before = uint64(block.timestamp + 1 hours);
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(10 * ONE, "v1", 0, before);
        vm.warp(before);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.Expired.selector, uint256(before)));
        vault.redeem(v, sig);
        vm.warp(before - 1);
        vault.redeem(v, sig);
        assertEq(token.balanceOf(merchant), 10 * ONE);
    }

    function test_voucher_notYetValid() public {
        _openLine(uint128(100 * ONE));
        uint64 afterT = uint64(block.timestamp + 1 hours);
        (QAgentVault.Voucher memory v, bytes memory sig) =
            _voucher(10 * ONE, "v1", afterT, uint64(block.timestamp + 1 days));
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.NotYetValid.selector, uint256(afterT)));
        vault.redeem(v, sig);
        vm.warp(afterT + 1);
        vault.redeem(v, sig);
        assertEq(token.balanceOf(merchant), 10 * ONE);
    }

    function test_voucher_windowIsSigned() public {
        _openLine(uint128(100 * ONE));
        (QAgentVault.Voucher memory v, bytes memory sig) =
            _voucher(10 * ONE, "v1", 0, uint64(block.timestamp + 1 hours));
        vm.warp(block.timestamp + 2 hours);
        v.validBefore = uint64(block.timestamp + 1 hours); // relayer tries to revive an expired voucher
        vm.expectRevert(); // signature no longer matches the issuer
        vault.redeem(v, sig);
    }

    function test_voucher_lineExpiryStillCaps() public {
        _openLine(uint128(100 * ONE)); // line ends in 7 days
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(10 * ONE, "v1", 0, type(uint64).max);
        vm.warp(block.timestamp + 7 days + 1);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.LineExpired.selector, merchant));
        vault.redeem(v, sig);
    }

    // ─── issuer revocation ───────────────────────────────────────────────

    function test_revokeIssuer_blocksNewLinesButHonoursOpenOne() public {
        _openLine(uint128(100 * ONE));
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(30 * ONE, "v1");

        vm.expectEmit(address(vault));
        emit QAgentVault.IssuerRevoked(issuer);
        vm.prank(owner);
        vault.revokeIssuer(issuer);
        assertTrue(vault.issuerRevoked(issuer));
        assertFalse(vault.isIssuer(issuer));

        // The merchant's guarantee: vouchers accepted against the open line still settle.
        vault.redeem(v, sig);
        assertEq(token.balanceOf(merchant), 30 * ONE);

        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.RevokedIssuer.selector, issuer));
        vault.extendLine(merchant, uint128(200 * ONE), uint64(block.timestamp + 8 days));
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.RevokedIssuer.selector, issuer));
        vault.openLine(makeAddr("m2"), issuer, uint128(ONE), uint64(block.timestamp + 1 days));
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.RevokedIssuer.selector, issuer));
        vault.setIssuer(issuer, true);
        vm.stopPrank();
    }

    function test_revokeIssuer_agentCannotUseIt() public {
        address m2 = makeAddr("m2");
        vm.startPrank(owner);
        vault.setLinePolicy(
            QAgentVault.LinePolicy({
                maxPerLine: uint128(50 * ONE), maxAgentReserved: uint128(100 * ONE), maxDuration: 2 days
            })
        );
        vault.setMerchant(m2, true);
        vault.setIssuer(issuer, true);
        vault.revokeIssuer(issuer);
        vm.stopPrank();
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.RevokedIssuer.selector, issuer));
        vault.openLine(m2, issuer, uint128(ONE), uint64(block.timestamp + 1 days));
    }

    function test_revokeIssuer_onlyOwner() public {
        vm.prank(agent);
        vm.expectRevert(QAgentVault.NotOwner.selector);
        vault.revokeIssuer(issuer);
        vm.prank(owner);
        vm.expectRevert(QAgentVault.ZeroAddress.selector);
        vault.revokeIssuer(address(0));
    }

    // ─── store-and-forward batches ───────────────────────────────────────

    function test_redeemBatch_skipsBadVouchers() public {
        _openLine(uint128(100 * ONE));
        (, uint256 thiefKey) = makeAddrAndKey("thief");
        QAgentVault.Voucher[] memory vs = new QAgentVault.Voucher[](5);
        bytes[] memory sigs = new bytes[](5);
        (vs[0], sigs[0]) = _voucher(40 * ONE, "good-1");
        (vs[1], sigs[1]) = _voucher(40 * ONE, "good-1"); // same id: replay inside the batch
        (vs[2], sigs[2]) = _voucher(10 * ONE, "late", 0, uint64(block.timestamp)); // already expired
        (vs[3], sigs[3]) = _voucher(70 * ONE, "too-big"); // 40 + 70 > 100
        (vs[4], sigs[4]) = _voucher(50 * ONE, "good-2");
        (QAgentVault.Voucher memory forged,) = _voucher(50 * ONE, "forged");
        bytes memory forgedSig = _signVoucher(thiefKey, forged);

        vm.expectEmit(address(vault));
        emit QAgentVault.VoucherRedeemed(merchant, 1, "good-1", 40 * ONE, relayer);
        vm.expectEmit(address(vault));
        emit QAgentVault.SettlementRejected("good-1", QAgentVault.VoucherAlreadyUsed.selector);
        vm.expectEmit(address(vault));
        emit QAgentVault.SettlementRejected("late", QAgentVault.Expired.selector);
        vm.expectEmit(address(vault));
        emit QAgentVault.SettlementRejected("too-big", QAgentVault.OverLine.selector);
        vm.expectEmit(address(vault));
        emit QAgentVault.VoucherRedeemed(merchant, 1, "good-2", 50 * ONE, relayer);
        vm.prank(relayer);
        assertEq(vault.redeemBatch(vs, sigs), 2);

        assertEq(token.balanceOf(merchant), 90 * ONE);
        assertEq(vault.reserved(), 10 * ONE);

        QAgentVault.Voucher[] memory one = new QAgentVault.Voucher[](1);
        bytes[] memory oneSig = new bytes[](1);
        one[0] = forged;
        oneSig[0] = forgedSig;
        vm.recordLogs();
        assertEq(vault.redeemBatch(one, oneSig), 0);
        assertEq(vm.getRecordedLogs().length, 1); // just the rejection
        assertEq(token.balanceOf(merchant), 90 * ONE);
    }

    function test_payBySigBatch_skipsBadPayments() public {
        QAgentVault.AgentPayment[] memory ps = new QAgentVault.AgentPayment[](4);
        bytes[] memory sigs = new bytes[](4);
        ps[0] = _payment(supplier, SUPPLIER_NAME, 20 * ONE, "ok-1");
        ps[1] = _payment(makeAddr("unknown"), SUPPLIER_NAME, ONE, "bad-payee");
        ps[2] = _payment(other, OTHER_NAME, 501 * ONE, "too-big");
        ps[3] = _payment(other, OTHER_NAME, 30 * ONE, "ok-2");
        ps[3].validBefore = uint64(block.timestamp + 5 minutes);
        for (uint256 i; i < 4; i++) {
            sigs[i] = _signPayment(vault, agentKey, ps[i]);
        }

        // A queued payment that expired while waiting for connectivity is rejected, not fatal.
        QAgentVault.AgentPayment[] memory late = new QAgentVault.AgentPayment[](1);
        bytes[] memory lateSig = new bytes[](1);
        late[0] = ps[3];
        lateSig[0] = sigs[3];

        vm.expectEmit(address(vault));
        emit QAgentVault.PaymentRelayed("ok-1", agent, relayer, 0);
        vm.expectEmit(address(vault));
        emit QAgentVault.SettlementRejected("bad-payee", QAgentVault.UnknownPayee.selector);
        vm.expectEmit(address(vault));
        emit QAgentVault.SettlementRejected("too-big", QAgentVault.OverPerPaymentCap.selector);
        vm.expectEmit(address(vault));
        emit QAgentVault.PaymentRelayed("ok-2", agent, relayer, 0);
        vm.prank(relayer);
        assertEq(vault.payBySigBatch(ps, sigs), 2);
        assertEq(token.balanceOf(supplier), 20 * ONE);
        assertEq(token.balanceOf(other), 30 * ONE);

        // replaying the whole batch settles nothing
        vm.prank(relayer);
        assertEq(vault.payBySigBatch(ps, sigs), 0);

        late[0].ref = "late";
        lateSig[0] = _signPayment(vault, agentKey, late[0]);
        vm.warp(block.timestamp + 5 minutes);
        vm.expectEmit(address(vault));
        emit QAgentVault.SettlementRejected("late", QAgentVault.Expired.selector);
        assertEq(vault.payBySigBatch(late, lateSig), 0);
    }

    function test_payBySigBatch_freezeRejectsAll() public {
        QAgentVault.AgentPayment[] memory ps = new QAgentVault.AgentPayment[](1);
        bytes[] memory sigs = new bytes[](1);
        ps[0] = _payment(supplier, SUPPLIER_NAME, ONE, "a");
        sigs[0] = _signPayment(vault, agentKey, ps[0]);
        vm.prank(owner);
        vault.setPaused(true);
        vm.expectEmit(address(vault));
        emit QAgentVault.SettlementRejected("a", QAgentVault.Paused.selector);
        assertEq(vault.payBySigBatch(ps, sigs), 0);
        assertFalse(vault.refUsed("a")); // a rejected item leaves no trace; it can settle after unfreezing
    }

    function test_batch_lengthMismatchAndEmpty() public {
        vm.expectRevert(QAgentVault.LengthMismatch.selector);
        vault.redeemBatch(new QAgentVault.Voucher[](1), new bytes[](0));
        vm.expectRevert(QAgentVault.LengthMismatch.selector);
        vault.payBySigBatch(new QAgentVault.AgentPayment[](0), new bytes[](2));
        assertEq(vault.redeemBatch(new QAgentVault.Voucher[](0), new bytes[](0)), 0);
        assertEq(vault.payBySigBatch(new QAgentVault.AgentPayment[](0), new bytes[](0)), 0);
    }

    function test_settleHooksOnlyForTheVaultItself() public {
        _openLine(uint128(100 * ONE));
        (QAgentVault.Voucher memory v, bytes memory sig) = _voucher(10 * ONE, "v1");
        vm.expectRevert(QAgentVault.OnlySelf.selector);
        vault.settleVoucher(v, sig, relayer);
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, ONE, "a");
        bytes memory psig = _signPayment(vault, agentKey, p);
        vm.expectRevert(QAgentVault.OnlySelf.selector);
        vault.settlePayment(p, psig, relayer);
    }

    function testFuzz_payBySigWindow(uint64 validAfter, uint64 validBefore, uint64 at) public {
        validAfter = uint64(bound(validAfter, 0, T0 + 10 days));
        validBefore = uint64(bound(validBefore, 1, T0 + 10 days));
        at = uint64(bound(at, T0, T0 + 10 days));
        QAgentVault.AgentPayment memory p = _payment(supplier, SUPPLIER_NAME, ONE, "f");
        p.validAfter = validAfter;
        p.validBefore = validBefore;
        bytes memory sig = _signPayment(vault, agentKey, p);
        vm.warp(at);
        bool inside = at > validAfter && at < validBefore;
        if (!inside) vm.expectRevert();
        vault.payBySig(p, sig);
        assertEq(token.balanceOf(supplier), inside ? ONE : 0);
    }
}
