// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";

/// @notice EIP-3009 signed transfers, as implemented by tUSD8 on Aevum.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title QAgentVault
/// @notice A keyless tUSD8 business account with two ways to spend:
///
///  1. **Agent payments (online).** An AI agent key can pay registered payees, but only inside
///     on-chain rules: payee must be registered and its name must match (Confirmation of Payee),
///     each invoice reference can be paid once, per-payment and daily caps apply, and anything
///     above the approval threshold waits for the owner. The owner can pause agent spending.
///
///  2. **Offline vouchers.** The owner opens a credit line for one merchant, bound to one issuer
///     key (for example a rider's phone). The line's money is reserved in the vault and can't be
///     withdrawn or spent by the agent until the line expires. The issuer signs vouchers offline;
///     the merchant checks them offline against the line it has cached; anyone submits them later.
///     Because a line pays only its own merchant, the merchant sees every voucher that can draw on
///     it, so it can refuse one that would overdraw the line. Pausing does not stop redemption:
///     that is the guarantee the merchant relies on. The owner's risk is capped at the line.
///     Every line has its own id, and vouchers sign it, so a voucher can never be redeemed against
///     a later line for the same merchant.
///
///  3. **The agent as line manager.** The owner can let the agent open and top up lines itself,
///     but only for merchants and rider keys the owner approved, within a per-line maximum, a
///     maximum duration and a total the agent may keep reserved. Pausing stops this too.
contract QAgentVault is EIP712 {
    using SafeERC20 for IERC20;

    // ─── Types ──────────────────────────────────────────────────────────────

    struct Payee {
        bytes32 nameHash; // keccak256 of the registered legal name, for Confirmation of Payee
        uint128 dailyCap; // 0 = only the vault-wide daily cap applies
        bool active;
    }

    struct Policy {
        uint128 maxPerPayment; // agent payments above this are refused outright
        uint128 dailyCap; // total agent spending per UTC day
        uint128 approvalThreshold; // agent payments above this wait for the owner
    }

    enum RequestStatus {
        None,
        Pending,
        Approved,
        Rejected
    }

    struct Request {
        address payee;
        uint128 amount;
        uint64 createdAt;
        RequestStatus status;
        bytes32 ref;
    }

    struct Line {
        address issuer; // the only key whose vouchers this line honours
        uint64 expiresAt; // last moment a voucher can be redeemed
        uint128 limit; // total the merchant can ever redeem on this line
        uint128 redeemed;
        uint64 id; // unique per line; vouchers sign it
        bool byAgent; // opened by the agent, so it counts toward the agent's reserve budget
    }

    struct Voucher {
        address merchant;
        uint256 amount;
        bytes32 voucherId; // random, chosen by the issuer
        uint64 issuedAt;
        uint64 lineId; // the line this voucher draws on
        uint64 validAfter; // redeemable only once block.timestamp > validAfter
        uint64 validBefore; // and only while block.timestamp < validBefore (EIP-3009 semantics)
    }

    /// @notice A payment an agent key signs offline. Anyone can submit it later (`payBySig`); it
    ///         goes through exactly the same rules as `pay`. `ref` is the one-time nonce.
    struct AgentPayment {
        address payee;
        bytes32 nameHash;
        uint256 amount;
        bytes32 ref;
        uint64 validAfter;
        uint64 validBefore;
    }

    /// @notice Limits on lines the agent opens or tops up by itself.
    struct LinePolicy {
        uint128 maxPerLine; // largest limit the agent may give one line
        uint128 maxAgentReserved; // total the agent may keep reserved across its lines
        uint64 maxDuration; // longest the agent may make a line last, in seconds
    }

    bytes32 public constant VOUCHER_TYPEHASH = keccak256(
        "Voucher(address merchant,uint256 amount,bytes32 voucherId,uint64 issuedAt,uint64 lineId,uint64 validAfter,uint64 validBefore)"
    );

    bytes32 public constant AGENT_PAYMENT_TYPEHASH = keccak256(
        "AgentPayment(address payee,bytes32 nameHash,uint256 amount,bytes32 ref,uint64 validAfter,uint64 validBefore)"
    );

    /// @notice A payment waiting for approval can be approved for this long, then it lapses.
    uint256 public constant APPROVAL_TTL = 7 days;

    // ─── State ──────────────────────────────────────────────────────────────

    IERC20 public immutable token;
    bytes32 public immutable webAuthnRpIdHash;
    bytes32 public immutable webAuthnOriginHash;
    address public owner;
    address public pendingOwner;
    bool public paused;
    Policy public policy;

    mapping(address agent => bool) public isAgent;
    mapping(address payee => Payee) public payees;
    mapping(bytes32 ref => bool) public refUsed;
    mapping(uint256 day => uint256) public spentOnDay;
    mapping(address payee => mapping(uint256 day => uint256)) public paidToPayeeOnDay;

    Request[] private _requests;
    mapping(uint256 requestId => bytes32 nameHash) private _requestNameHash;

    mapping(address merchant => Line) public lines;
    mapping(address merchant => mapping(bytes32 voucherId => bool)) public voucherUsed;
    /// @notice Money held back for open voucher lines. Never available to the agent or to withdraw.
    uint256 public reserved;
    /// @notice The part of `reserved` that sits on lines the agent opened.
    uint256 public agentReserved;
    /// @notice Lines opened so far; the next line gets id `lineCount + 1`.
    uint64 public lineCount;
    LinePolicy public linePolicy;
    mapping(address merchant => bool) public isMerchant; // approved for agent-opened lines
    mapping(address issuer => bool) public isIssuer; // rider keys approved for agent-opened lines
    /// @notice Issuer keys the owner has revoked for good (e.g. a lost phone). No new line can be
    ///         opened for them and their lines can't be raised. Lines already open stay redeemable:
    ///         that is the merchant's guarantee, and the owner's loss is capped at the line.
    mapping(address issuer => bool) public issuerRevoked;

    /// @notice A rider key that lives in a phone's secure hardware (a passkey, P-256). It never
    ///         leaves the chip, and each voucher needs the rider's fingerprint, face or screen lock.
    struct Passkey {
        bytes32 x;
        bytes32 y;
    }

    struct WebAuthnSig {
        bytes authenticatorData;
        string clientDataJSON;
        uint256 challengeIndex;
        uint256 typeIndex;
        bytes32 r;
        bytes32 s;
    }

    /// @notice Passkeys by their issuer address, `passkeyAddress(x, y)`. A line whose issuer is a
    ///         registered passkey takes WebAuthn signatures instead of ECDSA ones.
    mapping(address issuer => Passkey) public passkeys;

    uint256 private constant P256_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;
    uint256 private constant P256_HALF_N = P256_N / 2;

    // ─── Events ─────────────────────────────────────────────────────────────

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event OwnerChanged(address indexed owner);
    event OwnerProposed(address indexed pendingOwner);
    event LinePolicySet(uint128 maxPerLine, uint128 maxAgentReserved, uint64 maxDuration);
    event MerchantSet(address indexed merchant, bool allowed);
    event IssuerSet(address indexed issuer, bool allowed);
    event PasskeyRegistered(address indexed issuer, bytes32 x, bytes32 y);
    event AgentSet(address indexed agent, bool allowed);
    event PolicySet(uint128 maxPerPayment, uint128 dailyCap, uint128 approvalThreshold);
    event PayeeSet(address indexed payee, bytes32 nameHash, uint128 dailyCap, bool active);
    event PausedSet(bool paused);
    event Paid(address indexed payee, uint256 amount, bytes32 indexed ref, address indexed by);
    event ApprovalRequested(uint256 indexed id, address indexed payee, uint256 amount, bytes32 ref);
    event RequestApproved(uint256 indexed id);
    event RequestRejected(uint256 indexed id);
    event LineOpened(
        address indexed merchant,
        address indexed issuer,
        uint64 indexed lineId,
        uint256 limit,
        uint64 expiresAt,
        address by
    );
    event LineExtended(
        address indexed merchant, uint64 indexed lineId, uint256 limit, uint64 expiresAt, address by
    );
    event LineClosed(address indexed merchant, uint64 indexed lineId, uint256 released);
    event VoucherRedeemed(
        address indexed merchant,
        uint64 indexed lineId,
        bytes32 indexed voucherId,
        uint256 amount,
        address submitter
    );
    event IssuerRevoked(address indexed issuer);
    /// @notice An offline-signed agent payment was submitted by `relayer`. `requestId` as `pay`.
    event PaymentRelayed(
        bytes32 indexed ref, address indexed agent, address indexed relayer, uint256 requestId
    );
    /// @notice A batch item was refused and skipped. `key` is the voucherId or payment ref;
    ///         `errorSelector` is the custom error it hit (0 if the call gave no reason).
    event SettlementRejected(bytes32 indexed key, bytes4 errorSelector);

    // ─── Errors ─────────────────────────────────────────────────────────────

    error NotOwner();
    error NotPendingOwner();
    error NotAgent();
    error Paused();
    error ZeroAmount();
    error ZeroAddress();
    error UnknownPayee(address payee);
    error PayeeNameMismatch(address payee);
    error RefAlreadyUsed(bytes32 ref);
    error OverPerPaymentCap(uint256 amount, uint256 cap);
    error OverDailyCap(uint256 wouldSpend, uint256 cap);
    error OverPayeeDailyCap(uint256 wouldSpend, uint256 cap);
    error InsufficientFree(uint256 amount, uint256 free);
    error NotPending(uint256 id);
    error RequestExpired(uint256 id);
    error BadMerchant();
    error WrongLine(uint64 lineId, uint64 current);
    error MerchantNotApproved(address merchant);
    error IssuerNotApproved(address issuer);
    error OverAgentLineLimit(uint256 limit, uint256 max);
    error OverAgentReserve(uint256 wouldReserve, uint256 max);
    error LineTooLong(uint64 expiresAt, uint64 max);
    error NotAgentLine(address merchant);
    error LineActive(address merchant);
    error LineNotOpen(address merchant);
    error LineExpired(address merchant);
    error BadExpiry();
    error LineCannotShrink();
    error WrongIssuer(address signer);
    error BadPasskey();
    error BadPasskeySignature();
    error BadWebAuthnConfig();
    error VoucherAlreadyUsed(bytes32 voucherId);
    error OverLine(uint256 wouldRedeem, uint256 limit);
    error NotYetValid(uint256 validAfter);
    error Expired(uint256 validBefore);
    error RevokedIssuer(address issuer);
    error LengthMismatch();
    error OnlySelf();

    // ─── Setup ──────────────────────────────────────────────────────────────

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyAgent() {
        if (!isAgent[msg.sender]) revert NotAgent();
        _;
    }

    constructor(
        IERC20 token_,
        address owner_,
        Policy memory policy_,
        string memory webAuthnOrigin_,
        string memory webAuthnRpId_
    ) EIP712("QAgentVault", "1") {
        if (address(token_) == address(0) || owner_ == address(0)) {
            revert ZeroAddress();
        }
        if (bytes(webAuthnOrigin_).length == 0 || bytes(webAuthnRpId_).length == 0) {
            revert BadWebAuthnConfig();
        }
        token = token_;
        webAuthnOriginHash = keccak256(bytes(webAuthnOrigin_));
        webAuthnRpIdHash = sha256(bytes(webAuthnRpId_));
        owner = owner_;
        policy = policy_;
        emit OwnerChanged(owner_);
        emit PolicySet(policy_.maxPerPayment, policy_.dailyCap, policy_.approvalThreshold);
    }

    // ─── Money in / out ─────────────────────────────────────────────────────

    function deposit(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(msg.sender, amount);
    }

    /// @notice Fund the vault with a signed EIP-3009 authorization; the signer pays no gas.
    /// @dev `to` in the signed message must be this vault, so only this contract can submit it.
    function depositWithAuthorization(
        address from,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        if (amount == 0) revert ZeroAmount();
        IERC3009(address(token))
            .receiveWithAuthorization(from, address(this), amount, validAfter, validBefore, nonce, v, r, s);
        emit Deposited(from, amount);
    }

    /// @notice Balance not held back for voucher lines.
    function free() public view returns (uint256) {
        uint256 bal = token.balanceOf(address(this));
        return bal > reserved ? bal - reserved : 0;
    }

    function withdraw(address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        uint256 f = free();
        if (amount > f) revert InsufficientFree(amount, f);
        token.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    // ─── Owner configuration ────────────────────────────────────────────────

    /// @notice Step 1 of handing over the vault. Nothing changes until the new owner accepts,
    ///         so a mistyped address can't lose the vault.
    function proposeOwner(address newOwner) external onlyOwner {
        pendingOwner = newOwner; // address(0) cancels a proposal
        emit OwnerProposed(newOwner);
    }

    /// @notice Step 2: the proposed owner takes over.
    function acceptOwner() external {
        if (msg.sender != pendingOwner || msg.sender == address(0)) revert NotPendingOwner();
        owner = msg.sender;
        pendingOwner = address(0);
        emit OwnerChanged(msg.sender);
    }

    function setAgent(address agent, bool allowed) external onlyOwner {
        if (agent == address(0)) revert ZeroAddress();
        isAgent[agent] = allowed;
        emit AgentSet(agent, allowed);
    }

    function setPolicy(Policy calldata p) external onlyOwner {
        policy = p;
        emit PolicySet(p.maxPerPayment, p.dailyCap, p.approvalThreshold);
    }

    function setPayee(address payee, bytes32 nameHash, uint128 dailyCap, bool active) external onlyOwner {
        if (payee == address(0)) revert ZeroAddress();
        payees[payee] = Payee({nameHash: nameHash, dailyCap: dailyCap, active: active});
        emit PayeeSet(payee, nameHash, dailyCap, active);
    }

    /// @notice Limits for lines the agent opens or tops up by itself. All zero = the agent can't.
    function setLinePolicy(LinePolicy calldata p) external onlyOwner {
        linePolicy = p;
        emit LinePolicySet(p.maxPerLine, p.maxAgentReserved, p.maxDuration);
    }

    /// @notice Merchants the agent may open lines for.
    function setMerchant(address merchant, bool allowed) external onlyOwner {
        if (merchant == address(0)) revert ZeroAddress();
        isMerchant[merchant] = allowed;
        emit MerchantSet(merchant, allowed);
    }

    /// @notice Rider keys the agent may bind lines to.
    function setIssuer(address issuer, bool allowed) external onlyOwner {
        if (issuer == address(0)) revert ZeroAddress();
        if (allowed && issuerRevoked[issuer]) revert RevokedIssuer(issuer);
        isIssuer[issuer] = allowed;
        emit IssuerSet(issuer, allowed);
    }

    /// @notice Permanently revoke an issuer key (lost or compromised phone). Blocks new lines and
    ///         line top-ups for it, by the owner and the agent alike. Its open line, if any, stays
    ///         redeemable until it expires: merchants accepted vouchers against it in good faith.
    function revokeIssuer(address issuer) external onlyOwner {
        if (issuer == address(0)) revert ZeroAddress();
        issuerRevoked[issuer] = true;
        isIssuer[issuer] = false;
        emit IssuerSet(issuer, false);
        emit IssuerRevoked(issuer);
    }

    /// @notice The issuer address of a passkey: the last 20 bytes of keccak256(x, y). No ECDSA key
    ///         can sign for it, and it can only ever stand for this one public key.
    function passkeyAddress(bytes32 x, bytes32 y) public pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encode(x, y)))));
    }

    /// @notice Record a passkey so lines can name it as their issuer. Open to anyone: the address
    ///         is derived from the key, so registering cannot take over someone else's address.
    ///         Approving it for agent-opened lines is still the owner's call (`setIssuer`).
    function registerPasskey(bytes32 x, bytes32 y) external returns (address issuer) {
        if (!P256.isValidPublicKey(x, y)) revert BadPasskey();
        issuer = passkeyAddress(x, y);
        passkeys[issuer] = Passkey(x, y);
        emit PasskeyRegistered(issuer, x, y);
    }

    /// @notice Emergency stop for the agent: payments and line management. Voucher redemption is
    ///         deliberately not affected.
    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit PausedSet(p);
    }

    // ─── Agent payments ─────────────────────────────────────────────────────

    /// @notice Dry run of `pay`: returns (ok, needsApproval, reason) without changing state.
    function check(address payee, bytes32 nameHash, uint256 amount, bytes32 ref)
        external
        view
        returns (bool ok, bool needsApproval, string memory reason)
    {
        if (paused) return (false, false, "paused");
        if (amount == 0) return (false, false, "zero amount");
        Payee memory p = payees[payee];
        if (!p.active) return (false, false, "unknown payee");
        if (p.nameHash != nameHash) return (false, false, "payee name mismatch");
        if (refUsed[ref]) return (false, false, "invoice already paid");
        if (amount > policy.maxPerPayment) return (false, false, "over per-payment cap");
        if (amount > policy.approvalThreshold) return (true, true, "needs owner approval");
        uint256 day = block.timestamp / 1 days;
        if (spentOnDay[day] + amount > policy.dailyCap) return (false, false, "over daily cap");
        if (p.dailyCap != 0 && paidToPayeeOnDay[payee][day] + amount > p.dailyCap) {
            return (false, false, "over payee daily cap");
        }
        if (amount > free()) return (false, false, "insufficient free balance");
        return (true, false, "ok");
    }

    /// @notice Pay a registered payee. Above the approval threshold this files a request instead.
    /// @param nameHash keccak256 of the payee name the agent read from the invoice.
    /// @param ref Unique invoice reference; each can be paid (or requested) once.
    /// @return requestId 0 if paid immediately, otherwise the approval request id + 1.
    function pay(address payee, bytes32 nameHash, uint256 amount, bytes32 ref)
        external
        onlyAgent
        returns (uint256 requestId)
    {
        return _pay(msg.sender, payee, nameHash, amount, ref);
    }

    function agentPaymentDigest(AgentPayment calldata p) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    AGENT_PAYMENT_TYPEHASH, p.payee, p.nameHash, p.amount, p.ref, p.validAfter, p.validBefore
                )
            )
        );
    }

    /// @notice Submit a payment an agent key signed offline. Anyone can relay it; the signer must
    ///         still be an agent, the vault must not be paused, and every `pay` rule applies.
    ///         `ref` is the nonce: a signed payment settles at most once, and only inside its window.
    /// @return requestId as `pay`.
    function payBySig(AgentPayment calldata p, bytes calldata signature)
        external
        returns (uint256 requestId)
    {
        return _payBySig(p, signature, msg.sender);
    }

    function _payBySig(AgentPayment calldata p, bytes calldata signature, address relayer)
        private
        returns (uint256 requestId)
    {
        _checkWindow(p.validAfter, p.validBefore);
        address agent = ECDSA.recover(agentPaymentDigest(p), signature);
        if (!isAgent[agent]) revert NotAgent();
        requestId = _pay(agent, p.payee, p.nameHash, p.amount, p.ref);
        emit PaymentRelayed(p.ref, agent, relayer, requestId);
    }

    function _pay(address agent, address payee, bytes32 nameHash, uint256 amount, bytes32 ref)
        private
        returns (uint256 requestId)
    {
        if (paused) revert Paused();
        if (amount == 0) revert ZeroAmount();
        Payee memory p = payees[payee];
        if (!p.active) revert UnknownPayee(payee);
        if (p.nameHash != nameHash) revert PayeeNameMismatch(payee);
        if (refUsed[ref]) revert RefAlreadyUsed(ref);
        if (amount > policy.maxPerPayment) revert OverPerPaymentCap(amount, policy.maxPerPayment);
        refUsed[ref] = true;

        if (amount > policy.approvalThreshold) {
            uint256 id = _requests.length;
            _requests.push(
                Request({
                    payee: payee,
                    amount: uint128(amount),
                    createdAt: uint64(block.timestamp),
                    status: RequestStatus.Pending,
                    ref: ref
                })
            );
            _requestNameHash[id] = nameHash;
            emit ApprovalRequested(id, payee, amount, ref);
            return id + 1;
        }

        _spend(payee, p.dailyCap, amount, true);
        token.safeTransfer(payee, amount);
        emit Paid(payee, amount, ref, agent);
        return 0;
    }

    /// @notice Owner approves a waiting payment. Daily caps don't block it (a human signed off),
    ///         but it still counts toward them and can't touch money reserved for voucher lines.
    function approve(uint256 id) external onlyOwner {
        Request storage r = _pending(id);
        if (block.timestamp > uint256(r.createdAt) + APPROVAL_TTL) revert RequestExpired(id);
        Payee memory p = payees[r.payee];
        if (!p.active) revert UnknownPayee(r.payee);
        if (p.nameHash != _requestNameHash[id]) revert PayeeNameMismatch(r.payee);
        if (r.amount > policy.maxPerPayment) revert OverPerPaymentCap(r.amount, policy.maxPerPayment);
        r.status = RequestStatus.Approved;
        _spend(r.payee, p.dailyCap, r.amount, false);
        token.safeTransfer(r.payee, r.amount);
        emit RequestApproved(id);
        emit Paid(r.payee, r.amount, r.ref, msg.sender);
    }

    /// @notice Owner turns down a waiting payment. Its invoice reference stays used.
    function reject(uint256 id) external onlyOwner {
        _pending(id).status = RequestStatus.Rejected;
        emit RequestRejected(id);
    }

    function requestCount() external view returns (uint256) {
        return _requests.length;
    }

    function getRequest(uint256 id) external view returns (Request memory) {
        return _requests[id];
    }

    function _pending(uint256 id) private view returns (Request storage r) {
        if (id >= _requests.length) revert NotPending(id);
        r = _requests[id];
        if (r.status != RequestStatus.Pending) revert NotPending(id);
    }

    function _spend(address payee, uint128 payeeCap, uint256 amount, bool enforceCaps) private {
        uint256 day = block.timestamp / 1 days;
        uint256 total = spentOnDay[day] + amount;
        uint256 toPayee = paidToPayeeOnDay[payee][day] + amount;
        if (enforceCaps) {
            if (total > policy.dailyCap) revert OverDailyCap(total, policy.dailyCap);
            if (payeeCap != 0 && toPayee > payeeCap) revert OverPayeeDailyCap(toPayee, payeeCap);
        }
        uint256 f = free();
        if (amount > f) revert InsufficientFree(amount, f);
        spentOnDay[day] = total;
        paidToPayeeOnDay[payee][day] = toPayee;
    }

    // ─── Offline voucher lines ──────────────────────────────────────────────

    /// @notice Reserve `limit` for `merchant`, honouring only vouchers signed by `issuer` for this
    ///         line, redeemable until `expiresAt`. A merchant can have one line at a time.
    ///         The owner can open any line; the agent only within `linePolicy` (see setLinePolicy).
    function openLine(address merchant, address issuer, uint128 limit, uint64 expiresAt)
        external
        returns (uint64 lineId)
    {
        bool byAgent = _lineCaller();
        if (merchant == address(0) || issuer == address(0)) revert ZeroAddress();
        if (merchant == address(this) || merchant == address(token)) revert BadMerchant();
        if (limit == 0) revert ZeroAmount();
        if (expiresAt <= block.timestamp) revert BadExpiry();
        if (lines[merchant].limit != 0) revert LineActive(merchant);
        if (issuerRevoked[issuer]) revert RevokedIssuer(issuer);
        if (byAgent) {
            if (!isMerchant[merchant]) revert MerchantNotApproved(merchant);
            if (!isIssuer[issuer]) revert IssuerNotApproved(issuer);
            _checkAgentLine(limit, limit, expiresAt);
            agentReserved += limit;
        }
        _reserve(limit);
        lineId = ++lineCount;
        lines[merchant] = Line({
            issuer: issuer, expiresAt: expiresAt, limit: limit, redeemed: 0, id: lineId, byAgent: byAgent
        });
        emit LineOpened(merchant, issuer, lineId, limit, expiresAt, msg.sender);
    }

    /// @notice Raise a line's limit and/or push its expiry later. Lines can only get better for
    ///         the merchant; they can never shrink, change issuer or expire sooner. The agent can
    ///         only top up lines it opened, within `linePolicy`.
    function extendLine(address merchant, uint128 newLimit, uint64 newExpiresAt) external {
        bool byAgent = _lineCaller();
        Line storage l = lines[merchant];
        if (l.limit == 0) revert LineNotOpen(merchant);
        if (block.timestamp > l.expiresAt) revert LineExpired(merchant);
        if (newLimit < l.limit || newExpiresAt < l.expiresAt) revert LineCannotShrink();
        if (issuerRevoked[l.issuer]) revert RevokedIssuer(l.issuer);
        uint256 extra = newLimit - l.limit;
        if (byAgent) {
            if (!l.byAgent) revert NotAgentLine(merchant);
            _checkAgentLine(newLimit, extra, newExpiresAt);
            agentReserved += extra;
        } else if (l.byAgent) {
            // The owner topping up an agent's line takes it over: it leaves the agent's budget, so
            // `agentReserved` only ever reflects what the agent itself chose to reserve.
            agentReserved -= l.limit - l.redeemed;
            l.byAgent = false;
        }
        _reserve(extra);
        l.limit = newLimit;
        l.expiresAt = newExpiresAt;
        emit LineExtended(merchant, l.id, newLimit, newExpiresAt, msg.sender);
    }

    /// @notice After a line ends, release whatever the merchant didn't redeem back to the vault.
    ///         Anyone can call it: the money can only go back to the vault's free balance.
    function closeLine(address merchant) external {
        Line memory l = lines[merchant];
        if (l.limit == 0) revert LineNotOpen(merchant);
        if (block.timestamp <= l.expiresAt) revert LineActive(merchant);
        uint256 unused = l.limit - l.redeemed;
        reserved -= unused;
        if (l.byAgent) agentReserved -= unused;
        delete lines[merchant];
        emit LineClosed(merchant, l.id, unused);
    }

    function voucherDigest(Voucher calldata v) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    VOUCHER_TYPEHASH,
                    v.merchant,
                    v.amount,
                    v.voucherId,
                    v.issuedAt,
                    v.lineId,
                    v.validAfter,
                    v.validBefore
                )
            )
        );
    }

    /// @notice Redeem a signed voucher. Anyone can submit it (the merchant, a relayer, the issuer
    ///         once back online); the money always goes to `v.merchant`.
    function redeem(Voucher calldata v, bytes calldata signature) external {
        _redeem(v, signature, msg.sender);
    }

    // ─── Store-and-forward batches ──────────────────────────────────────────

    /// @notice Settle a queue of vouchers in one transaction. A voucher that fails (expired, used,
    ///         over the line...) is skipped with `SettlementRejected` instead of sinking the batch.
    /// @return settled how many were redeemed.
    function redeemBatch(Voucher[] calldata vs, bytes[] calldata signatures)
        external
        returns (uint256 settled)
    {
        if (vs.length != signatures.length) revert LengthMismatch();
        for (uint256 i; i < vs.length; ++i) {
            try this.settleVoucher(vs[i], signatures[i], msg.sender) {
                ++settled;
            } catch (bytes memory reason) {
                emit SettlementRejected(vs[i].voucherId, _selector(reason));
            }
        }
    }

    /// @notice Settle a queue of offline-signed agent payments; failures are skipped as in `redeemBatch`.
    /// @return settled how many went through (paid, or filed for approval).
    function payBySigBatch(AgentPayment[] calldata ps, bytes[] calldata signatures)
        external
        returns (uint256 settled)
    {
        if (ps.length != signatures.length) revert LengthMismatch();
        for (uint256 i; i < ps.length; ++i) {
            try this.settlePayment(ps[i], signatures[i], msg.sender) {
                ++settled;
            } catch (bytes memory reason) {
                emit SettlementRejected(ps[i].ref, _selector(reason));
            }
        }
    }

    /// @dev Only callable by the vault itself, from a batch: it lets one item revert on its own.
    function settleVoucher(Voucher calldata v, bytes calldata signature, address submitter) external {
        if (msg.sender != address(this)) revert OnlySelf();
        _redeem(v, signature, submitter);
    }

    /// @dev Only callable by the vault itself, from a batch.
    function settlePayment(AgentPayment calldata p, bytes calldata signature, address relayer) external {
        if (msg.sender != address(this)) revert OnlySelf();
        _payBySig(p, signature, relayer);
    }

    function _selector(bytes memory reason) private pure returns (bytes4 sel) {
        if (reason.length >= 4) {
            assembly {
                sel := mload(add(reason, 32))
            }
        }
    }

    /// @dev EIP-3009 window: valid strictly after `validAfter` and strictly before `validBefore`.
    function _checkWindow(uint256 validAfter, uint256 validBefore) private view {
        if (block.timestamp <= validAfter) revert NotYetValid(validAfter);
        if (block.timestamp >= validBefore) revert Expired(validBefore);
    }

    function _redeem(Voucher calldata v, bytes calldata signature, address submitter) private {
        Line storage l = lines[v.merchant];
        if (l.limit == 0) revert LineNotOpen(v.merchant);
        if (v.lineId != l.id) revert WrongLine(v.lineId, l.id);
        if (block.timestamp > l.expiresAt) revert LineExpired(v.merchant);
        if (v.amount == 0) revert ZeroAmount();
        _checkWindow(v.validAfter, v.validBefore);
        Passkey memory k = passkeys[l.issuer];
        if (k.x != 0) {
            if (!verifyPasskey(voucherDigest(v), signature, k.x, k.y)) revert BadPasskeySignature();
        } else {
            address signer = ECDSA.recover(voucherDigest(v), signature);
            if (signer != l.issuer) revert WrongIssuer(signer);
        }
        if (voucherUsed[v.merchant][v.voucherId]) revert VoucherAlreadyUsed(v.voucherId);
        uint256 after_ = uint256(l.redeemed) + v.amount;
        if (after_ > l.limit) revert OverLine(after_, l.limit);

        voucherUsed[v.merchant][v.voucherId] = true;
        l.redeemed = uint128(after_);
        reserved -= v.amount;
        if (l.byAgent) agentReserved -= v.amount;
        token.safeTransfer(v.merchant, v.amount);
        emit VoucherRedeemed(v.merchant, l.id, v.voucherId, v.amount, submitter);
    }

    /// @notice Check a WebAuthn (passkey) signature over `digest`.
    /// @param signature abi.encode(bytes authenticatorData, string clientDataJSON,
    ///        uint256 challengeIndex, uint256 typeIndex, bytes32 r, bytes32 s)
    /// @dev Requires user presence and verification, the configured RP ID hash and origin,
    ///      assertion type, and the digest as the challenge.
    function verifyPasskey(bytes32 digest, bytes calldata signature, bytes32 x, bytes32 y)
        public
        view
        returns (bool)
    {
        WebAuthnSig memory w = abi.decode(signature, (WebAuthnSig));
        if (w.authenticatorData.length < 37) return false;
        bytes memory authenticatorData = w.authenticatorData;
        bytes32 rpIdHash;
        assembly ("memory-safe") {
            rpIdHash := mload(add(authenticatorData, 32))
        }
        if (rpIdHash != webAuthnRpIdHash) return false;
        if (uint8(w.authenticatorData[32]) & 0x05 != 0x05) return false; // UP and UV
        if (!_clientDataOk(bytes(w.clientDataJSON), w.challengeIndex, w.typeIndex, digest)) return false;
        bytes32 s = w.s;
        if (uint256(s) > P256_HALF_N) s = bytes32(P256_N - uint256(s)); // authenticators may return high s
        return P256.verify(
            sha256(abi.encodePacked(w.authenticatorData, sha256(bytes(w.clientDataJSON)))), w.r, s, x, y
        );
    }

    function _clientDataOk(bytes memory c, uint256 challengeIndex, uint256 typeIndex, bytes32 digest)
        private
        view
        returns (bool)
    {
        if (!_at(c, typeIndex, bytes('"type":"webauthn.get"'))) return false;
        if (!_originOk(c)) return false;
        bytes memory want =
            bytes.concat('"challenge":"', bytes(Base64.encodeURL(abi.encodePacked(digest))), '"');
        return _at(c, challengeIndex, want);
    }

    function _originOk(bytes memory c) private view returns (bool) {
        bytes memory originPrefix = bytes('"origin":"');
        bytes memory crossOriginFalse = bytes('"crossOrigin":false');
        uint256 originIndex = type(uint256).max;
        uint256 originMatches;
        uint256 crossOriginMatches;
        for (uint256 i; i + originPrefix.length <= c.length; ++i) {
            if (_at(c, i, originPrefix)) {
                originIndex = i;
                ++originMatches;
            }
            if (_at(c, i, crossOriginFalse)) ++crossOriginMatches;
        }
        if (originMatches != 1 || crossOriginMatches != 1) return false;

        uint256 start = originIndex + originPrefix.length;
        uint256 end = start;
        while (end < c.length && c[end] != '"') ++end;
        if (end == c.length) return false;
        bytes memory origin = new bytes(end - start);
        for (uint256 i; i < origin.length; ++i) {
            origin[i] = c[start + i];
        }
        return keccak256(origin) == webAuthnOriginHash;
    }

    function _at(bytes memory data, uint256 i, bytes memory part) private pure returns (bool) {
        if (i + part.length > data.length) return false;
        for (uint256 j; j < part.length; ++j) {
            if (data[i + j] != part[j]) return false;
        }
        return true;
    }

    /// @dev true if the agent is calling (and may), false for the owner; reverts for anyone else.
    function _lineCaller() private view returns (bool byAgent) {
        if (msg.sender == owner) return false;
        if (!isAgent[msg.sender]) revert NotAgent();
        if (paused) revert Paused();
        return true;
    }

    function _checkAgentLine(uint256 newLimit, uint256 extra, uint64 expiresAt) private view {
        LinePolicy memory p = linePolicy;
        if (newLimit > p.maxPerLine) revert OverAgentLineLimit(newLimit, p.maxPerLine);
        uint256 maxEnd = block.timestamp + p.maxDuration;
        if (expiresAt > maxEnd) revert LineTooLong(expiresAt, uint64(maxEnd));
        uint256 would = agentReserved + extra;
        if (would > p.maxAgentReserved) revert OverAgentReserve(would, p.maxAgentReserved);
    }

    function _reserve(uint256 amount) private {
        if (amount == 0) return;
        uint256 f = free();
        if (amount > f) revert InsufficientFree(amount, f);
        reserved += amount;
    }
}
