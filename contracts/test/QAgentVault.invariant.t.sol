// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {QAgentVault} from "../src/QAgentVault.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Drives the vault with random sequences of owner, agent, rider, relayer and attacker
///         actions. Every call is bounded to something that could really happen; calls that the
///         vault refuses are fine (that's the point), and are simply skipped.
contract VaultHandler is Test {
    QAgentVault public vault;
    MockUSD8 public token;
    address public owner;
    address public agent;
    address public attacker = makeAddr("attacker");
    address public issuer;
    uint256 internal issuerKey;
    uint256 internal agentKey;
    address internal payee = makeAddr("payee");
    bytes32 internal constant NAME = keccak256("PAYEE LTD");

    address[3] public merchants;

    // ghost state: what the test knows independently of the vault's own bookkeeping
    mapping(address => uint256) public ghostLimitGranted; // sum of every limit ever given to a merchant's lines
    mapping(address => uint256) public ghostVoucherPaid; // tUSD8 a merchant received through redeem()
    mapping(uint256 => uint256) public ghostAgentDirectSpend; // per day, agent payments that went out without approval
    uint256 public ghostMaxDay;
    uint256 public calls;
    uint256 internal nonce;

    constructor(
        QAgentVault v,
        MockUSD8 t,
        address owner_,
        address agent_,
        address issuer_,
        uint256 issuerKey_
    ) {
        vault = v;
        token = t;
        owner = owner_;
        agent = agent_;
        issuer = issuer_;
        issuerKey = issuerKey_;
        address a;
        (a, agentKey) = makeAddrAndKey("agent");
        require(a == agent_, "agent key");
        merchants = [makeAddr("m0"), makeAddr("m1"), makeAddr("m2")];
        vm.prank(owner);
        vault.setPayee(payee, NAME, 0, true);
    }

    function merchantAt(uint256 i) external view returns (address) {
        return merchants[i];
    }

    function _m(uint256 seed) internal view returns (address) {
        return merchants[seed % 3];
    }

    // ── owner ─────────────────────────────────────────────

    function deposit(uint256 amount) external {
        amount = bound(amount, 1, 500e6);
        token.mint(address(vault), amount);
        calls++;
    }

    function ownerOpenLine(uint256 seed, uint256 limit, uint256 duration) external {
        limit = bound(limit, 1, 300e6);
        duration = bound(duration, 1, 10 days);
        vm.prank(owner);
        try vault.openLine(_m(seed), issuer, uint128(limit), uint64(block.timestamp + duration)) {
            ghostLimitGranted[_m(seed)] += limit;
        } catch {}
        calls++;
    }

    function ownerExtend(uint256 seed, uint256 extra, uint256 more) external {
        address m = _m(seed);
        (, uint64 exp, uint128 lim,,,) = vault.lines(m);
        if (lim == 0) return;
        extra = bound(extra, 0, 100e6);
        more = bound(more, 0, 3 days);
        vm.prank(owner);
        try vault.extendLine(m, uint128(lim + extra), uint64(exp + more)) {
            ghostLimitGranted[m] += extra;
        } catch {}
        calls++;
    }

    function withdraw(uint256 amount) external {
        amount = bound(amount, 1, 1_000e6);
        vm.prank(owner);
        try vault.withdraw(owner, amount) {} catch {}
        calls++;
    }

    function approveSome(uint256 idSeed) external {
        uint256 n = vault.requestCount();
        if (n == 0) return;
        vm.prank(owner);
        try vault.approve(idSeed % n) {} catch {}
        calls++;
    }

    function togglePause(bool p) external {
        vm.prank(owner);
        vault.setPaused(p);
        calls++;
    }

    // ── agent ─────────────────────────────────────────────

    function agentPay(uint256 amount) external {
        amount = bound(amount, 1, 600e6);
        uint256 before = token.balanceOf(payee);
        vm.prank(agent);
        try vault.pay(payee, NAME, amount, keccak256(abi.encode("inv", nonce++))) returns (
            uint256 requestId
        ) {
            if (requestId == 0) {
                uint256 day = block.timestamp / 1 days;
                ghostAgentDirectSpend[day] += token.balanceOf(payee) - before;
                if (day > ghostMaxDay) ghostMaxDay = day;
            }
        } catch {}
        calls++;
    }

    /// The agent signs offline; an untrusted relayer submits it, possibly late or early.
    function relayAgentPayment(uint256 amount, uint256 startOffset, uint256 length, bool forged) external {
        amount = bound(amount, 1, 600e6);
        startOffset = bound(startOffset, 0, 2 hours);
        length = bound(length, 0, 4 hours);
        QAgentVault.AgentPayment memory p = QAgentVault.AgentPayment({
            payee: forged ? attacker : payee,
            nameHash: NAME,
            amount: amount,
            ref: keccak256(abi.encode("sig", nonce++)),
            validAfter: uint64(block.timestamp - 1 + startOffset),
            validBefore: uint64(block.timestamp + startOffset + length)
        });
        uint256 key = forged ? uint256(keccak256("attacker-key")) : agentKey;
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(key, vault.agentPaymentDigest(p));
        uint256 before = token.balanceOf(payee);
        vm.prank(attacker);
        try vault.payBySig(p, abi.encodePacked(r, s, vv)) returns (uint256 requestId) {
            if (requestId == 0) {
                uint256 day = block.timestamp / 1 days;
                ghostAgentDirectSpend[day] += token.balanceOf(payee) - before;
                if (day > ghostMaxDay) ghostMaxDay = day;
            }
        } catch {}
        calls++;
    }

    function agentOpenLine(uint256 seed, uint256 limit, uint256 duration) external {
        limit = bound(limit, 1, 120e6);
        duration = bound(duration, 1, 5 days);
        vm.prank(agent);
        try vault.openLine(_m(seed), issuer, uint128(limit), uint64(block.timestamp + duration)) {
            ghostLimitGranted[_m(seed)] += limit;
        } catch {}
        calls++;
    }

    function agentExtend(uint256 seed, uint256 extra) external {
        address m = _m(seed);
        (, uint64 exp, uint128 lim,,,) = vault.lines(m);
        if (lim == 0) return;
        extra = bound(extra, 0, 60e6);
        vm.prank(agent);
        try vault.extendLine(m, uint128(lim + extra), exp) {
            ghostLimitGranted[m] += extra;
        } catch {}
        calls++;
    }

    // ── rider, merchant, relayer ──────────────────────────

    /// A merchant's queued vouchers, settled in one batch by an untrusted relayer.
    function redeemBatch(uint256 seed, uint256 a1, uint256 a2, bool dup) external {
        address m = _m(seed);
        (,,,, uint64 lineId,) = vault.lines(m);
        QAgentVault.Voucher[] memory vs = new QAgentVault.Voucher[](2);
        bytes[] memory sigs = new bytes[](2);
        uint256[2] memory amts = [bound(a1, 1, 150e6), bound(a2, 1, 150e6)];
        bytes32 id0 = keccak256(abi.encode("b", nonce++));
        for (uint256 i; i < 2; i++) {
            vs[i] = QAgentVault.Voucher({
                merchant: m,
                amount: amts[i],
                voucherId: (dup && i == 1) ? id0 : keccak256(abi.encode("b", nonce++, i)),
                issuedAt: uint64(block.timestamp),
                lineId: lineId,
                validAfter: 0,
                validBefore: uint64(block.timestamp + 1 days)
            });
            if (i == 0) vs[0].voucherId = id0;
            (uint8 vv, bytes32 r, bytes32 s) = vm.sign(issuerKey, vault.voucherDigest(vs[i]));
            sigs[i] = abi.encodePacked(r, s, vv);
        }
        uint256 before = token.balanceOf(m);
        vm.prank(attacker);
        vault.redeemBatch(vs, sigs); // never reverts as a whole
        ghostVoucherPaid[m] += token.balanceOf(m) - before;
        calls++;
    }

    function redeem(uint256 seed, uint256 amount, bool reuse) external {
        address m = _m(seed);
        (,,,, uint64 lineId,) = vault.lines(m);
        amount = bound(amount, 1, 150e6);
        bytes32 id = reuse ? bytes32(uint256(1)) : keccak256(abi.encode("v", nonce++));
        QAgentVault.Voucher memory v = QAgentVault.Voucher({
            merchant: m,
            amount: amount,
            voucherId: id,
            issuedAt: uint64(block.timestamp),
            lineId: lineId,
            validAfter: 0,
            validBefore: type(uint64).max
        });
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(issuerKey, vault.voucherDigest(v));
        uint256 before = token.balanceOf(m);
        vm.prank(attacker); // relayers are untrusted; the money must still go to the merchant
        try vault.redeem(v, abi.encodePacked(r, s, vv)) {
            ghostVoucherPaid[m] += token.balanceOf(m) - before;
        } catch {}
        calls++;
    }

    function closeLine(uint256 seed) external {
        vm.prank(attacker);
        try vault.closeLine(_m(seed)) {} catch {}
        calls++;
    }

    function warp(uint256 secs) external {
        secs = bound(secs, 1, 2 days);
        vm.warp(block.timestamp + secs);
        calls++;
    }

    // ── attacker ──────────────────────────────────────────

    function attackerTries(uint256 which, uint256 amount) external {
        amount = bound(amount, 1, 100e6);
        vm.startPrank(attacker);
        uint256 w = which % 6;
        if (w == 0) {
            try vault.withdraw(attacker, amount) {} catch {}
        }
        if (w == 1) {
            try vault.pay(payee, NAME, amount, keccak256(abi.encode("x", nonce++))) {} catch {}
        }
        if (w == 2) {
            try vault.openLine(attacker, attacker, uint128(amount), uint64(block.timestamp + 1 days)) {}
                catch {}
        }
        if (w == 3) {
            try vault.setAgent(attacker, true) {} catch {}
        }
        if (w == 4) {
            try vault.acceptOwner() {} catch {}
        }
        if (w == 5) {
            // a voucher signed by the attacker's own key
            (address m,) = (_m(amount), 0);
            (,,,, uint64 lineId,) = vault.lines(m);
            QAgentVault.Voucher memory v = QAgentVault.Voucher({
                merchant: m,
                amount: amount,
                voucherId: bytes32(amount),
                issuedAt: 0,
                lineId: lineId,
                validAfter: 0,
                validBefore: type(uint64).max
            });
            (uint8 vv, bytes32 r, bytes32 s) =
                vm.sign(uint256(keccak256("attacker-key")), vault.voucherDigest(v));
            try vault.redeem(v, abi.encodePacked(r, s, vv)) {} catch {}
        }
        vm.stopPrank();
        calls++;
    }
}

contract QAgentVaultInvariantTest is Test {
    QAgentVault vault;
    MockUSD8 token;
    VaultHandler handler;
    address owner = makeAddr("owner");
    address agent = makeAddr("agent");

    uint128 constant DAILY_CAP = 300e6;
    uint128 constant MAX_AGENT_RESERVED = 200e6;

    function setUp() public {
        vm.warp(1_765_000_000);
        (address issuer, uint256 issuerKey) = makeAddrAndKey("rider");
        token = new MockUSD8();
        vault = new QAgentVault(
            IERC20(address(token)),
            owner,
            QAgentVault.Policy({maxPerPayment: 500e6, dailyCap: DAILY_CAP, approvalThreshold: 100e6}),
            "https://qagent-testnet.vercel.app",
            "qagent-testnet.vercel.app"
        );
        token.mint(address(vault), 1_000e6);
        handler = new VaultHandler(vault, token, owner, agent, issuer, issuerKey);
        vm.startPrank(owner);
        vault.setAgent(agent, true);
        vault.setLinePolicy(
            QAgentVault.LinePolicy({
                maxPerLine: 120e6, maxAgentReserved: MAX_AGENT_RESERVED, maxDuration: 5 days
            })
        );
        for (uint256 i; i < 3; i++) {
            vault.setMerchant(handler.merchantAt(i), true);
        }
        vault.setIssuer(issuer, true);
        vm.stopPrank();
        targetContract(address(handler));
    }

    /// Reserved money always exists: the vault can always pay every open line in full.
    function invariant_reserveIsAlwaysBacked() public view {
        assertGe(token.balanceOf(address(vault)), vault.reserved());
    }

    /// The vault's reserve bookkeeping matches its lines exactly, and so does the agent's share.
    function invariant_reserveMatchesLines() public view {
        uint256 sum;
        uint256 agentSum;
        for (uint256 i; i < 3; i++) {
            (,, uint128 limit, uint128 redeemed,, bool byAgent) = vault.lines(handler.merchantAt(i));
            assertLe(redeemed, limit);
            sum += limit - redeemed;
            if (byAgent) agentSum += limit - redeemed;
        }
        assertEq(vault.reserved(), sum);
        assertEq(vault.agentReserved(), agentSum);
    }

    /// The agent never keeps more reserved than the owner allowed.
    function invariant_agentReserveWithinBudget() public view {
        assertLe(vault.agentReserved(), MAX_AGENT_RESERVED);
    }

    /// A merchant can never receive more through vouchers than the limits it was granted.
    function invariant_vouchersNeverOverpay() public view {
        for (uint256 i; i < 3; i++) {
            address m = handler.merchantAt(i);
            assertLe(handler.ghostVoucherPaid(m), handler.ghostLimitGranted(m));
        }
    }

    /// Without the owner's approval, the agent never sends more than the daily cap in a day.
    function invariant_agentDailyCap() public view {
        uint256 last = handler.ghostMaxDay();
        for (uint256 d = last > 30 ? last - 30 : 0; d <= last; d++) {
            assertLe(handler.ghostAgentDirectSpend(d), DAILY_CAP);
        }
    }

    /// The attacker never gets a single unit, and never gains a role.
    function invariant_attackerGetsNothing() public view {
        assertEq(token.balanceOf(handler.attacker()), 0);
        assertFalse(vault.isAgent(handler.attacker()));
        assertEq(vault.owner(), owner);
    }
}
