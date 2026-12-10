// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {QAgentVault} from "../src/QAgentVault.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Vouchers signed by a passkey (P-256 in the phone's secure hardware, WebAuthn).
contract QAgentVaultPasskeyTest is Test {
    MockUSD8 token;
    QAgentVault vault;
    address owner = makeAddr("owner");
    address agent = makeAddr("agent");
    address merchant = makeAddr("merchant");
    uint256 constant KEY = 0xA11CE5EC2E7;
    bytes32 px;
    bytes32 py;
    address rider;
    uint256 constant ONE = 1e6;
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;
    bytes constant RP_HASH = hex"fd5d6ce0e1df3d4368f6ab1c7efc3364f2dd05c5bc5d968d63827df0d5d3fb7e";
    string constant ORIGIN = "https://qagent-testnet.vercel.app";
    string constant RP_ID = "qagent-testnet.vercel.app";

    function setUp() public {
        vm.warp(1_765_000_000);
        token = new MockUSD8();
        vault = new QAgentVault(
            IERC20(address(token)),
            owner,
            QAgentVault.Policy(uint128(500 * ONE), uint128(300 * ONE), uint128(100 * ONE)),
            ORIGIN,
            RP_ID
        );
        token.mint(address(vault), 100 * ONE);
        (uint256 x, uint256 y) = vm.publicKeyP256(KEY);
        (px, py) = (bytes32(x), bytes32(y));
        rider = vault.registerPasskey(px, py);
        vm.startPrank(owner);
        vault.setAgent(agent, true);
        vault.openLine(merchant, rider, uint128(10 * ONE), uint64(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function _voucher(uint256 amount, bytes32 id) internal view returns (QAgentVault.Voucher memory) {
        return QAgentVault.Voucher(merchant, amount, id, uint64(block.timestamp), 1, 0, type(uint64).max);
    }

    function _json(bytes32 digest) internal pure returns (string memory) {
        return _jsonWithOrigin(digest, ORIGIN);
    }

    function _jsonWithOrigin(bytes32 digest, string memory origin) internal pure returns (string memory) {
        return string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(digest)),
            '","origin":"',
            origin,
            '","crossOrigin":false}'
        );
    }

    function _sign(bytes32, bytes1 flags, string memory json, uint256 key)
        internal
        pure
        returns (bytes memory)
    {
        return _signWithRpHash(flags, json, key, RP_HASH);
    }

    function _signWithRpHash(bytes1 flags, string memory json, uint256 key, bytes memory rpHash)
        internal
        pure
        returns (bytes memory)
    {
        bytes memory authData = bytes.concat(rpHash, flags, hex"00000001");
        bytes32 h = sha256(bytes.concat(authData, sha256(bytes(json))));
        (bytes32 r, bytes32 s) = vm.signP256(key, h);
        return abi.encode(QAgentVault.WebAuthnSig(authData, json, 23, 1, r, s));
    }

    function _signed(QAgentVault.Voucher memory v) internal view returns (bytes memory) {
        bytes32 d = vault.voucherDigest(v);
        return _sign(d, 0x05, _json(d), KEY);
    }

    function test_registerDerivesAddress() public view {
        assertEq(rider, address(uint160(uint256(keccak256(abi.encode(px, py))))));
        assertEq(rider, vault.passkeyAddress(px, py));
        (bytes32 x, bytes32 y) = vault.passkeys(rider);
        assertEq(x, px);
        assertEq(y, py);
    }

    function test_registerRejectsPointOffCurve() public {
        vm.expectRevert(QAgentVault.BadPasskey.selector);
        vault.registerPasskey(px, bytes32(uint256(py) ^ 1));
    }

    function test_redeemWithPasskey() public {
        QAgentVault.Voucher memory v = _voucher(2 * ONE, "fuel-1");
        bytes memory sig = _signed(v);
        uint256 gasBefore = gasleft();
        vault.redeem(v, sig);
        emit log_named_uint("redeem gas (P-256 in Solidity)", gasBefore - gasleft());
        assertEq(token.balanceOf(merchant), 2 * ONE);
        vm.expectRevert(abi.encodeWithSelector(QAgentVault.VoucherAlreadyUsed.selector, bytes32("fuel-1")));
        vault.redeem(v, sig);
    }

    function test_highSAccepted() public {
        QAgentVault.Voucher memory v = _voucher(ONE, "hs");
        bytes32 d = vault.voucherDigest(v);
        QAgentVault.WebAuthnSig memory w =
            abi.decode(_sign(d, 0x05, _json(d), KEY), (QAgentVault.WebAuthnSig));
        w.s = bytes32(N - uint256(w.s));
        vault.redeem(v, abi.encode(w));
        assertEq(token.balanceOf(merchant), ONE);
    }

    function test_tamperedAmountRefused() public {
        QAgentVault.Voucher memory v = _voucher(ONE, "t");
        bytes memory sig = _signed(v);
        v.amount = 5 * ONE;
        vm.expectRevert(QAgentVault.BadPasskeySignature.selector);
        vault.redeem(v, sig);
    }

    function test_otherPasskeyRefused() public {
        QAgentVault.Voucher memory v = _voucher(ONE, "o");
        bytes32 d = vault.voucherDigest(v);
        bytes memory sig = _sign(d, 0x05, _json(d), KEY + 1);
        vm.expectRevert(QAgentVault.BadPasskeySignature.selector);
        vault.redeem(v, sig);
    }

    function test_needsFingerprint() public {
        QAgentVault.Voucher memory v = _voucher(ONE, "uv");
        bytes32 d = vault.voucherDigest(v);
        bytes memory presentOnly = _sign(d, 0x01, _json(d), KEY);
        bytes memory verifiedOnly = _sign(d, 0x04, _json(d), KEY);
        vm.expectRevert(QAgentVault.BadPasskeySignature.selector);
        vault.redeem(v, presentOnly);
        vm.expectRevert(QAgentVault.BadPasskeySignature.selector);
        vault.redeem(v, verifiedOnly);
    }

    function test_wrongChallengeOrTypeRefused() public {
        QAgentVault.Voucher memory v = _voucher(ONE, "c");
        bytes32 d = vault.voucherDigest(v);
        bytes memory otherChallenge = _sign(d, 0x05, _json(keccak256("other")), KEY);
        string memory create = string.concat(
            '{"type":"webauthn.create","challenge":"',
            Base64.encodeURL(abi.encodePacked(d)),
            '","origin":"x"}'
        );
        bytes memory createSig = _sign(d, 0x05, create, KEY);
        vm.expectRevert(QAgentVault.BadPasskeySignature.selector);
        vault.redeem(v, otherChallenge);
        vm.expectRevert(QAgentVault.BadPasskeySignature.selector);
        vault.redeem(v, createSig);
    }

    function test_badIndexesAndShortDataRefused() public view {
        QAgentVault.Voucher memory v = _voucher(ONE, "i");
        bytes32 d = vault.voucherDigest(v);
        QAgentVault.WebAuthnSig memory w =
            abi.decode(_sign(d, 0x05, _json(d), KEY), (QAgentVault.WebAuthnSig));
        w.challengeIndex = 10_000;
        assertFalse(vault.verifyPasskey(d, abi.encode(w), px, py));
        w.challengeIndex = 23;
        w.authenticatorData = hex"0005";
        assertFalse(vault.verifyPasskey(d, abi.encode(w), px, py));
    }

    function test_wrongRpIdHashRefused() public view {
        QAgentVault.Voucher memory v = _voucher(ONE, "wrong-rp");
        bytes32 digest = vault.voucherDigest(v);
        bytes memory wrongRpHash = abi.encodePacked(sha256("attacker.example"));
        bytes memory sig = _signWithRpHash(0x05, _json(digest), KEY, wrongRpHash);
        assertFalse(vault.verifyPasskey(digest, sig, px, py));
    }

    function test_wrongOriginRefused() public view {
        QAgentVault.Voucher memory v = _voucher(ONE, "wrong-origin");
        bytes32 digest = vault.voucherDigest(v);
        bytes memory sig = _sign(digest, 0x05, _jsonWithOrigin(digest, "https://attacker.example"), KEY);
        assertFalse(vault.verifyPasskey(digest, sig, px, py));
    }

    function test_crossOriginAssertionRefused() public view {
        QAgentVault.Voucher memory v = _voucher(ONE, "cross-origin");
        bytes32 digest = vault.voucherDigest(v);
        string memory json = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(digest)),
            '","origin":"',
            ORIGIN,
            '","crossOrigin":true}'
        );
        bytes memory sig = _sign(digest, 0x05, json, KEY);
        assertFalse(vault.verifyPasskey(digest, sig, px, py));
    }

    function test_ecdsaCannotSignForPasskeyLine() public {
        (, uint256 k) = makeAddrAndKey("someone");
        QAgentVault.Voucher memory v = _voucher(ONE, "e");
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(k, vault.voucherDigest(v));
        vm.expectRevert(); // decoding an ECDSA signature as WebAuthn fails
        vault.redeem(v, abi.encodePacked(r, s, vv));
    }

    function test_agentLineForApprovedPasskey() public {
        address m2 = makeAddr("m2");
        vm.startPrank(owner);
        vault.setLinePolicy(QAgentVault.LinePolicy(uint128(5 * ONE), uint128(5 * ONE), 3 days));
        vault.setMerchant(m2, true);
        vault.setIssuer(rider, true);
        vm.stopPrank();
        vm.prank(agent);
        vault.openLine(m2, rider, uint128(ONE), uint64(block.timestamp + 1 days));
        QAgentVault.Voucher memory v =
            QAgentVault.Voucher(m2, ONE / 2, "a", uint64(block.timestamp), 2, 0, type(uint64).max);
        vault.redeem(v, _signed(v));
        assertEq(token.balanceOf(m2), ONE / 2);
    }
}
