// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IQorePQC {
    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        view
        returns (bool valid);

    function pqcKeyStatus(address account)
        external
        view
        returns (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven);
}

/// @notice Optional, separate receipt anchor for QDay accounts with a possession-proven ML-DSA-87 key.
/// @dev Does not modify or replace QAgentVault. It fails closed when QDay's PQC precompiles are inactive.
contract QAgentPQVerifier {
    address public constant PQC_VERIFY = address(0x0A01);
    address public constant PQC_KEY_STATUS = address(0x0A02);
    uint8 public constant ML_DSA_87_ALGORITHM_ID = 1;
    uint256 public constant ML_DSA_87_PUBLIC_KEY_LENGTH = 2592;
    uint256 public constant ML_DSA_87_SIGNATURE_LENGTH = 4627;

    mapping(address account => mapping(address vault => mapping(bytes32 root => bool))) public
        anchoredReceipts;

    error EmptyRoot();
    error ZeroLeafCount();
    error ZeroVault();
    error ReceiptAlreadyAnchored(address account, address vault, bytes32 root);
    error PrecompileUnavailable(address precompile);
    error InvalidPrecompileResponse(address precompile);
    error PQCKeyNotRegistered(address account);
    error UnsupportedPQCAlgorithm(uint8 algorithmId);
    error PQCKeyPossessionUnproven(address account);
    error InvalidPQCKeyLength(uint256 actualLength);
    error InvalidPQCSignatureLength(uint256 actualLength);
    error InvalidPQCSignature();

    event ReceiptAnchored(
        address indexed account,
        address indexed vault,
        bytes32 indexed root,
        uint64 leafCount,
        bytes32 messageHash
    );

    function receiptMessage(address account, address vault, bytes32 root, uint64 leafCount)
        public
        view
        returns (bytes memory)
    {
        return abi.encode(
            "QAgentPQReceiptAnchor/v1", block.chainid, address(this), account, vault, root, leafCount
        );
    }

    function anchorReceipt(address vault, bytes32 root, uint64 leafCount, bytes calldata signature) external {
        if (vault == address(0)) revert ZeroVault();
        if (root == bytes32(0)) revert EmptyRoot();
        if (leafCount == 0) revert ZeroLeafCount();
        if (anchoredReceipts[msg.sender][vault][root]) {
            revert ReceiptAlreadyAnchored(msg.sender, vault, root);
        }
        if (signature.length != ML_DSA_87_SIGNATURE_LENGTH) {
            revert InvalidPQCSignatureLength(signature.length);
        }

        bytes memory pubkey = _registeredPublicKey(msg.sender);
        bytes memory message = receiptMessage(msg.sender, vault, root, leafCount);
        _verifyReceipt(pubkey, signature, message);

        anchoredReceipts[msg.sender][vault][root] = true;
        emit ReceiptAnchored(msg.sender, vault, root, leafCount, keccak256(message));
    }

    function _registeredPublicKey(address account) private view returns (bytes memory pubkey) {
        (bool statusSuccess, bytes memory statusData) =
            PQC_KEY_STATUS.staticcall(abi.encodeWithSelector(IQorePQC.pqcKeyStatus.selector, account));
        if (!statusSuccess || statusData.length == 0) revert PrecompileUnavailable(PQC_KEY_STATUS);
        if (statusData.length < 160) revert InvalidPrecompileResponse(PQC_KEY_STATUS);

        (bool registered, uint8 algorithmId, bytes memory key, bool possessionProven) =
            abi.decode(statusData, (bool, uint8, bytes, bool));
        if (!registered) revert PQCKeyNotRegistered(account);
        if (algorithmId != ML_DSA_87_ALGORITHM_ID) revert UnsupportedPQCAlgorithm(algorithmId);
        if (!possessionProven) revert PQCKeyPossessionUnproven(account);
        if (key.length != ML_DSA_87_PUBLIC_KEY_LENGTH) revert InvalidPQCKeyLength(key.length);
        return key;
    }

    function _verifyReceipt(bytes memory pubkey, bytes calldata signature, bytes memory message)
        private
        view
    {
        (bool verifySuccess, bytes memory verifyData) = PQC_VERIFY.staticcall(
            abi.encodeWithSelector(IQorePQC.pqcVerify.selector, pubkey, signature, message)
        );
        if (!verifySuccess || verifyData.length == 0) revert PrecompileUnavailable(PQC_VERIFY);
        if (verifyData.length != 32) revert InvalidPrecompileResponse(PQC_VERIFY);
        uint256 validWord = abi.decode(verifyData, (uint256));
        if (validWord > 1) revert InvalidPrecompileResponse(PQC_VERIFY);
        if (validWord == 0) revert InvalidPQCSignature();
    }
}
