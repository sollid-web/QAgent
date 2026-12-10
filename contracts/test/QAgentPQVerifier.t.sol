// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {QAgentPQVerifier} from "../src/QAgentPQVerifier.sol";

contract MockPQCKeyStatus {
    function pqcKeyStatus(address account)
        external
        pure
        returns (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven)
    {
        if (account == address(0x1002)) return (false, 1, bytes(""), true);
        if (account == address(0x1003)) return (true, 2, new bytes(2592), true);
        if (account == address(0x1004)) return (true, 1, new bytes(2592), false);
        if (account == address(0x1005)) return (true, 1, new bytes(1), true);
        return (true, 1, new bytes(2592), true);
    }
}

contract MockPQCVerify {
    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        pure
        returns (bool valid)
    {
        return pubkey.length == 2592 && signature.length == 4627 && signature[0] == 0x42 && message.length > 0;
    }
}

contract QAgentPQVerifierTest is Test {
    address private constant SIGNER = address(0x1001);
    address private constant VAULT = address(0xBEEF);
    bytes32 private constant ROOT = keccak256("receipt root");

    QAgentPQVerifier private verifier;

    function setUp() public {
        verifier = new QAgentPQVerifier();
        vm.etch(address(0x0A01), address(new MockPQCVerify()).code);
        vm.etch(address(0x0A02), address(new MockPQCKeyStatus()).code);
    }

    function testAnchorsOnlyRegisteredPossessionProvenMlDsa87Receipts() public {
        bytes memory message = verifier.receiptMessage(SIGNER, VAULT, ROOT, 3);
        assertEq(
            message,
            abi.encode(
                "QAgentPQReceiptAnchor/v1", block.chainid, address(verifier), SIGNER, VAULT, ROOT, uint64(3)
            )
        );

        vm.prank(SIGNER);
        verifier.anchorReceipt(VAULT, ROOT, 3, _validSignature());

        assertTrue(verifier.anchoredReceipts(SIGNER, VAULT, ROOT));
    }

    function testRejectsReplay() public {
        vm.prank(SIGNER);
        verifier.anchorReceipt(VAULT, ROOT, 3, _validSignature());

        vm.expectRevert(
            abi.encodeWithSelector(QAgentPQVerifier.ReceiptAlreadyAnchored.selector, SIGNER, VAULT, ROOT)
        );
        vm.prank(SIGNER);
        verifier.anchorReceipt(VAULT, ROOT, 3, _validSignature());
    }

    function testRejectsUnregisteredKeys() public {
        vm.expectRevert(
            abi.encodeWithSelector(QAgentPQVerifier.PQCKeyNotRegistered.selector, address(0x1002))
        );
        vm.prank(address(0x1002));
        verifier.anchorReceipt(VAULT, ROOT, 3, _validSignature());
    }

    function testRejectsWrongAlgorithmAndUnprovenPossession() public {
        vm.expectRevert(abi.encodeWithSelector(QAgentPQVerifier.UnsupportedPQCAlgorithm.selector, 2));
        vm.prank(address(0x1003));
        verifier.anchorReceipt(VAULT, ROOT, 3, _validSignature());

        vm.expectRevert(
            abi.encodeWithSelector(QAgentPQVerifier.PQCKeyPossessionUnproven.selector, address(0x1004))
        );
        vm.prank(address(0x1004));
        verifier.anchorReceipt(VAULT, ROOT, 3, _validSignature());
    }

    function testRejectsWrongKeyAndSignatureSizesAndInvalidSignature() public {
        vm.expectRevert(abi.encodeWithSelector(QAgentPQVerifier.InvalidPQCKeyLength.selector, 1));
        vm.prank(address(0x1005));
        verifier.anchorReceipt(VAULT, ROOT, 3, _validSignature());

        vm.expectRevert(abi.encodeWithSelector(QAgentPQVerifier.InvalidPQCSignatureLength.selector, 1));
        vm.prank(SIGNER);
        verifier.anchorReceipt(VAULT, ROOT, 3, bytes("x"));

        bytes memory invalidSignature = new bytes(4627);
        vm.expectRevert(QAgentPQVerifier.InvalidPQCSignature.selector);
        vm.prank(SIGNER);
        verifier.anchorReceipt(VAULT, ROOT, 3, invalidSignature);
    }

    function testInactivePrecompilesCauseFailClosedRevert() public {
        vm.etch(address(0x0A02), bytes(""));
        vm.expectRevert(
            abi.encodeWithSelector(QAgentPQVerifier.PrecompileUnavailable.selector, address(0x0A02))
        );
        vm.prank(SIGNER);
        verifier.anchorReceipt(VAULT, ROOT, 3, _validSignature());
    }

    function _validSignature() private pure returns (bytes memory signature) {
        signature = new bytes(4627);
        signature[0] = 0x42;
    }
}
