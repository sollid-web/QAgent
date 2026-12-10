// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {QAgentVault} from "../src/QAgentVault.sol";
import {QAgentSessionAccount, PackedUserOperation} from "../src/QAgentSessionAccount.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// The test contract plays the EntryPoint: it calls validateUserOp, then execute, as EntryPoint v0.7 does.
contract QAgentSessionAccountTest is Test {
    MockUSD8 token;
    QAgentVault vault;
    QAgentSessionAccount account;

    address owner;
    uint256 ownerKey;
    address session;
    uint256 sessionKey;
    address supplier = makeAddr("supplier");
    address attacker = makeAddr("attacker");

    bytes32 constant NAME = keccak256("ADEBAYO FOODS LTD");
    uint256 constant ONE = 1e6;
    uint48 until;

    function setUp() public {
        vm.warp(1_765_000_000);
        (owner, ownerKey) = makeAddrAndKey("owner");
        (session, sessionKey) = makeAddrAndKey("agent-session");
        token = new MockUSD8();
        vault = new QAgentVault(
            IERC20(address(token)),
            owner,
            QAgentVault.Policy({
                maxPerPayment: uint128(5 * ONE),
                dailyCap: uint128(10 * ONE),
                approvalThreshold: uint128(3 * ONE)
            }),
            "https://qagent-testnet.vercel.app",
            "qagent-testnet.vercel.app"
        );
        token.mint(address(vault), 100 * ONE);
        until = uint48(block.timestamp + 1 days);
        account =
            new QAgentSessionAccount(address(this), address(vault), owner, session, until, uint128(2 * ONE));
        vm.startPrank(owner);
        vault.setPayee(supplier, NAME, 0, true);
        vault.setAgent(address(account), true);
        vm.stopPrank();
    }

    // ─── helpers ────────────────────────────────────────────────────────

    function payCall(address payee, bytes32 name, uint256 amount, bytes32 ref)
        internal
        view
        returns (bytes memory)
    {
        return abi.encodeCall(
            account.execute, (address(vault), 0, abi.encodeCall(vault.pay, (payee, name, amount, ref)))
        );
    }

    function op(bytes memory callData, uint256 key, bytes32 hash)
        internal
        pure
        returns (PackedUserOperation memory o)
    {
        o.callData = callData;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, MessageHashUtils.toEthSignedMessageHash(hash));
        o.signature = abi.encodePacked(r, s, v);
    }

    function validate(bytes memory callData, uint256 key) internal returns (uint256) {
        bytes32 hash = keccak256(abi.encode(callData, key));
        return account.validateUserOp(op(callData, key, hash), hash, 0);
    }

    // ─── validation: the session key's scope ────────────────────────────

    function test_sessionKey_payInScope_validUntilSession() public {
        uint256 vd = validate(payCall(supplier, NAME, ONE, "INV-1"), sessionKey);
        assertEq(vd & 1, 0, "signature accepted");
        assertEq(uint48(vd >> 160), until, "EntryPoint enforces the expiry");
    }

    function test_sessionKey_overSessionCap_rejected() public {
        assertEq(validate(payCall(supplier, NAME, 2 * ONE + 1, "INV-1"), sessionKey), 1);
    }

    function test_sessionKey_otherTarget_rejected() public {
        bytes memory transfer = abi.encodeCall(IERC20.transfer, (attacker, ONE));
        assertEq(validate(abi.encodeCall(account.execute, (address(token), 0, transfer)), sessionKey), 1);
    }

    function test_sessionKey_otherVaultFunction_rejected() public {
        bytes memory unpause = abi.encodeCall(vault.setPaused, (false));
        assertEq(validate(abi.encodeCall(account.execute, (address(vault), 0, unpause)), sessionKey), 1);
    }

    function test_sessionKey_sendingValue_rejected() public {
        bytes memory data = abi.encodeCall(vault.pay, (supplier, NAME, ONE, bytes32("INV-1")));
        assertEq(validate(abi.encodeCall(account.execute, (address(vault), 1, data)), sessionKey), 1);
    }

    function test_sessionKey_accountAdmin_rejected() public {
        assertEq(
            validate(
                abi.encodeCall(account.setSession, (session, type(uint48).max, type(uint128).max)), sessionKey
            ),
            1
        );
        assertEq(validate(abi.encodeCall(account.setOwner, (attacker)), sessionKey), 1);
    }

    function test_sessionKey_truncatedOrPaddedPay_rejected() public {
        bytes memory shortPay = abi.encodePacked(vault.pay.selector, abi.encode(supplier, NAME));
        assertEq(validate(abi.encodeCall(account.execute, (address(vault), 0, shortPay)), sessionKey), 1);
        bytes memory longPay =
            abi.encodePacked(abi.encodeCall(vault.pay, (supplier, NAME, ONE, bytes32("X"))), uint256(0));
        assertEq(validate(abi.encodeCall(account.execute, (address(vault), 0, longPay)), sessionKey), 1);
        assertEq(validate(hex"b61d27", sessionKey), 1);
    }

    function test_revokedSession_rejected() public {
        vm.prank(owner);
        account.revokeSession();
        assertEq(validate(payCall(supplier, NAME, ONE, "INV-1"), sessionKey), 1);
        assertEq(account.sessionKey(), address(0));
    }

    function test_strangerSignature_rejected() public {
        (, uint256 k) = makeAddrAndKey("stranger");
        assertEq(validate(payCall(supplier, NAME, ONE, "INV-1"), k), 1);
    }

    function test_malformedSignature_rejected() public {
        PackedUserOperation memory o;
        o.callData = payCall(supplier, NAME, ONE, "INV-1");
        o.signature = hex"1234";
        assertEq(account.validateUserOp(o, bytes32(uint256(1)), 0), 1);
    }

    function test_ownerSignature_anything() public {
        bytes memory transfer = abi.encodeCall(IERC20.transfer, (owner, ONE));
        assertEq(validate(abi.encodeCall(account.execute, (address(token), 0, transfer)), ownerKey), 0);
    }

    function test_onlyEntryPointValidates() public {
        PackedUserOperation memory o;
        vm.prank(attacker);
        vm.expectRevert(QAgentSessionAccount.NotEntryPoint.selector);
        account.validateUserOp(o, bytes32(0), 0);
    }

    function test_prefundsEntryPoint() public {
        vm.deal(address(account), 1 ether);
        uint256 before = address(this).balance;
        bytes memory c = payCall(supplier, NAME, ONE, "INV-1");
        bytes32 hash = keccak256(c);
        account.validateUserOp(op(c, sessionKey, hash), hash, 0.01 ether);
        assertEq(address(this).balance - before, 0.01 ether);
    }

    receive() external payable {}

    // ─── execution: the vault's rules still apply ───────────────────────

    function test_execute_paysThroughVault() public {
        account.execute(address(vault), 0, abi.encodeCall(vault.pay, (supplier, NAME, ONE, bytes32("INV-1"))));
        assertEq(token.balanceOf(supplier), ONE);
    }

    function test_execute_vaultStillRefusesWrongName() public {
        bytes memory data =
            abi.encodeCall(vault.pay, (supplier, keccak256("ADEBAYO F00DS LTD"), ONE, bytes32("INV-1")));
        vm.expectRevert(
            abi.encodeWithSelector(
                QAgentSessionAccount.CallFailed.selector,
                abi.encodeWithSelector(QAgentVault.PayeeNameMismatch.selector, supplier)
            )
        );
        account.execute(address(vault), 0, data);
    }

    function test_execute_vaultStillRefusesUnknownPayee() public {
        bytes memory data = abi.encodeCall(vault.pay, (attacker, NAME, ONE, bytes32("INV-1")));
        vm.expectRevert(
            abi.encodeWithSelector(
                QAgentSessionAccount.CallFailed.selector,
                abi.encodeWithSelector(QAgentVault.UnknownPayee.selector, attacker)
            )
        );
        account.execute(address(vault), 0, data);
    }

    function test_execute_onlyEntryPointOrOwner() public {
        vm.prank(session); // the session key itself can't skip the EntryPoint's checks
        vm.expectRevert(QAgentSessionAccount.NotOwnerOrEntryPoint.selector);
        account.execute(address(vault), 0, "");
        vm.prank(owner);
        account.execute(address(token), 0, abi.encodeCall(IERC20.balanceOf, (owner)));
    }

    function test_ownerAdmin_only() public {
        vm.prank(attacker);
        vm.expectRevert(QAgentSessionAccount.NotOwner.selector);
        account.setSession(attacker, until, 1);
        vm.prank(attacker);
        vm.expectRevert(QAgentSessionAccount.NotOwner.selector);
        account.revokeSession();
        vm.prank(attacker);
        vm.expectRevert(QAgentSessionAccount.NotOwner.selector);
        account.setOwner(attacker);
        vm.prank(owner);
        vm.expectRevert(QAgentSessionAccount.ZeroAddress.selector);
        account.setOwner(address(0));
        vm.prank(owner);
        vm.expectRevert(QAgentSessionAccount.ZeroAddress.selector);
        account.setSession(address(0), until, 1);
        vm.prank(owner);
        account.setOwner(attacker);
        assertEq(account.owner(), attacker);
    }

    function test_constructor_rejectsZero() public {
        vm.expectRevert(QAgentSessionAccount.ZeroAddress.selector);
        new QAgentSessionAccount(address(0), address(vault), owner, session, until, 1);
    }

    function test_constructor_noSession() public {
        QAgentSessionAccount a =
            new QAgentSessionAccount(address(this), address(vault), owner, address(0), until, 1);
        assertEq(a.sessionKey(), address(0));
        assertEq(a.maxPerPayment(), 0);
    }

    function test_ownerReplacesSession() public {
        (address next, uint256 nextKey) = makeAddrAndKey("next-session");
        vm.prank(owner);
        account.setSession(next, until, uint128(ONE));
        assertEq(validate(payCall(supplier, NAME, ONE, "INV-1"), sessionKey), 1, "old key out");
        assertEq(validate(payCall(supplier, NAME, ONE, "INV-1"), nextKey) & 1, 0, "new key in");
    }

    function test_inScope_view() public view {
        assertTrue(account.inScope(payCall(supplier, NAME, ONE, "INV-1")));
        assertFalse(account.inScope(payCall(supplier, NAME, 3 * ONE, "INV-1")));
    }
}
