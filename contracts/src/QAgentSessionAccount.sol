// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/// @dev ERC-4337 v0.7 user operation, as EntryPoint 0x0000000071727De22E5E9d8BAf0edAc6f37da032 passes it.
struct PackedUserOperation {
    address sender;
    uint256 nonce;
    bytes initCode;
    bytes callData;
    bytes32 accountGasLimits;
    uint256 preVerificationGas;
    bytes32 gasFees;
    bytes paymasterAndData;
    bytes signature;
}

interface IQAgentVaultPay {
    function pay(address payee, bytes32 nameHash, uint256 amount, bytes32 ref) external returns (uint256);
}

/// @title QAgentSessionAccount
/// @notice A smart account for the QAgent agent, driven through QDay's ERC-4337 bundler.
///         The owner (the business) can do anything. The agent holds a **session key** that can
///         do exactly one thing: make this account call `vault.pay(...)`, for at most
///         `maxPerPayment` per operation, until `validUntil`. The vault still applies every rule
///         (registered payee, name match, caps, approvals, pause): the session scope is a second,
///         independent fence around the agent key, and the owner revokes it in one transaction.
/// @dev Validation reads only this account's own storage and returns `validUntil` in
///      validationData (no TIMESTAMP opcode), so it meets the ERC-7562 rules bundlers enforce.
contract QAgentSessionAccount {
    using MessageHashUtils for bytes32;

    uint256 private constant SIG_FAILED = 1;

    address public immutable entryPoint;
    address public immutable vault;
    address public owner;

    /// @notice The agent's scoped key. Zero means no session.
    address public sessionKey;
    /// @notice Last second the session key's operations are valid (enforced by the EntryPoint).
    uint48 public validUntil;
    /// @notice Largest `amount` one session operation may pass to `vault.pay`, in tUSD8 units (6 decimals).
    uint128 public maxPerPayment;

    event SessionSet(address indexed key, uint48 validUntil, uint128 maxPerPayment);
    event SessionRevoked(address indexed key);
    event OwnerChanged(address indexed owner);

    error NotEntryPoint();
    error NotOwnerOrEntryPoint();
    error NotOwner();
    error ZeroAddress();
    error CallFailed(bytes reason);

    /// @param session_ The agent's first session key (zero for none); the owner can replace or revoke it.
    constructor(
        address entryPoint_,
        address vault_,
        address owner_,
        address session_,
        uint48 validUntil_,
        uint128 maxPerPayment_
    ) {
        if (entryPoint_ == address(0) || vault_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        entryPoint = entryPoint_;
        vault = vault_;
        owner = owner_;
        emit OwnerChanged(owner_);
        if (session_ != address(0)) {
            sessionKey = session_;
            validUntil = validUntil_;
            maxPerPayment = maxPerPayment_;
            emit SessionSet(session_, validUntil_, maxPerPayment_);
        }
    }

    receive() external payable {}

    modifier onlyOwner() {
        // The owner acts directly, or through a user operation it signed (which calls the account itself).
        if (msg.sender != owner && msg.sender != address(this)) revert NotOwner();
        _;
    }

    // ─── Owner ──────────────────────────────────────────────────────────────

    /// @notice Give the agent a session: `key` may make this account call `vault.pay`, up to
    ///         `maxPerPayment` per operation, until `until`.
    function setSession(address key, uint48 until, uint128 maxPerPayment_) external onlyOwner {
        if (key == address(0)) revert ZeroAddress();
        sessionKey = key;
        validUntil = until;
        maxPerPayment = maxPerPayment_;
        emit SessionSet(key, until, maxPerPayment_);
    }

    /// @notice Instantly end the agent's session. Its pending user operations then fail validation.
    function revokeSession() external onlyOwner {
        emit SessionRevoked(sessionKey);
        sessionKey = address(0);
        validUntil = 0;
        maxPerPayment = 0;
    }

    function setOwner(address owner_) external onlyOwner {
        if (owner_ == address(0)) revert ZeroAddress();
        owner = owner_;
        emit OwnerChanged(owner_);
    }

    // ─── ERC-4337 ───────────────────────────────────────────────────────────

    /// @notice Run a call. The EntryPoint calls this after `validateUserOp` accepted the operation;
    ///         the owner may also call it directly.
    function execute(address target, uint256 value, bytes calldata data) external returns (bytes memory result) {
        if (msg.sender != entryPoint && msg.sender != owner) revert NotOwnerOrEntryPoint();
        bool ok;
        (ok, result) = target.call{value: value}(data);
        if (!ok) revert CallFailed(result);
    }

    function validateUserOp(PackedUserOperation calldata op, bytes32 userOpHash, uint256 missingAccountFunds)
        external
        returns (uint256 validationData)
    {
        if (msg.sender != entryPoint) revert NotEntryPoint();
        validationData = _validate(op, userOpHash);
        if (missingAccountFunds != 0) {
            // Prefund the EntryPoint for gas. Failure is the EntryPoint's to detect.
            (bool ok,) = payable(msg.sender).call{value: missingAccountFunds}("");
            ok;
        }
    }

    function _validate(PackedUserOperation calldata op, bytes32 userOpHash) private view returns (uint256) {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(userOpHash.toEthSignedMessageHash(), op.signature);
        if (err != ECDSA.RecoverError.NoError) return SIG_FAILED;
        if (signer == owner) return 0;
        if (signer != sessionKey || signer == address(0)) return SIG_FAILED;
        if (!_inScope(op.callData)) return SIG_FAILED;
        // authorizer 0 (valid signature) | validUntil << 160 | validAfter 0 << 208
        return uint256(validUntil) << 160;
    }

    /// @notice Whether `callData` is something the session key may do: `execute(vault, 0, pay(...))`
    ///         with `amount <= maxPerPayment`.
    function inScope(bytes calldata callData) external view returns (bool) {
        return _inScope(callData);
    }

    function _inScope(bytes calldata callData) private view returns (bool) {
        if (callData.length < 4 || bytes4(callData[:4]) != this.execute.selector) return false;
        (address target, uint256 value, bytes memory data) = abi.decode(callData[4:], (address, uint256, bytes));
        if (target != vault || value != 0 || data.length != 4 + 4 * 32) return false;
        bytes4 sel;
        uint256 amount;
        assembly {
            sel := mload(add(data, 32))
            amount := mload(add(data, 100)) // 32 (length) + 4 (selector) + 2 * 32 (payee, nameHash)
        }
        return sel == IQAgentVaultPay.pay.selector && amount <= maxPerPayment;
    }
}
