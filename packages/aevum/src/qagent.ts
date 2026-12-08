import { keccak256, parseAbi, stringToHex, toHex, type Hex } from "viem";

/** ABI of contracts/src/QAgentVault.sol (the parts the agent, signer and web app use). */
export const qagentVaultAbi = parseAbi([
  "function token() view returns (address)",
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function APPROVAL_TTL() view returns (uint256)",
  "function agentReserved() view returns (uint256)",
  "function lineCount() view returns (uint64)",
  "function linePolicy() view returns (uint128 maxPerLine, uint128 maxAgentReserved, uint64 maxDuration)",
  "function isMerchant(address) view returns (bool)",
  "function isIssuer(address) view returns (bool)",
  "function issuerRevoked(address) view returns (bool)",
  "function VOUCHER_TYPEHASH() view returns (bytes32)",
  "function AGENT_PAYMENT_TYPEHASH() view returns (bytes32)",
  "function paused() view returns (bool)",
  "function policy() view returns (uint128 maxPerPayment, uint128 dailyCap, uint128 approvalThreshold)",
  "function isAgent(address) view returns (bool)",
  "function payees(address) view returns (bytes32 nameHash, uint128 dailyCap, bool active)",
  "function refUsed(bytes32) view returns (bool)",
  "function spentOnDay(uint256) view returns (uint256)",
  "function paidToPayeeOnDay(address, uint256) view returns (uint256)",
  "function free() view returns (uint256)",
  "function reserved() view returns (uint256)",
  "function requestCount() view returns (uint256)",
  "function getRequest(uint256 id) view returns ((address payee, uint128 amount, uint64 createdAt, uint8 status, bytes32 ref))",
  "function lines(address) view returns (address issuer, uint64 expiresAt, uint128 limit, uint128 redeemed, uint64 id, bool byAgent)",
  "function voucherUsed(address merchant, bytes32 voucherId) view returns (bool)",
  "function voucherDigest((address merchant, uint256 amount, bytes32 voucherId, uint64 issuedAt, uint64 lineId, uint64 validAfter, uint64 validBefore) v) view returns (bytes32)",
  "function check(address payee, bytes32 nameHash, uint256 amount, bytes32 ref) view returns (bool ok, bool needsApproval, string reason)",
  "function pay(address payee, bytes32 nameHash, uint256 amount, bytes32 ref) returns (uint256 requestId)",
  "function approve(uint256 id)",
  "function reject(uint256 id)",
  "function setPaused(bool p)",
  "function setAgent(address agent, bool allowed)",
  "function setPayee(address payee, bytes32 nameHash, uint128 dailyCap, bool active)",
  "function setPolicy((uint128 maxPerPayment, uint128 dailyCap, uint128 approvalThreshold) p)",
  "function deposit(uint256 amount)",
  "function withdraw(address to, uint256 amount)",
  "function openLine(address merchant, address issuer, uint128 limit, uint64 expiresAt) returns (uint64 lineId)",
  "function setLinePolicy((uint128 maxPerLine, uint128 maxAgentReserved, uint64 maxDuration) p)",
  "function setMerchant(address merchant, bool allowed)",
  "function setIssuer(address issuer, bool allowed)",
  "function revokeIssuer(address issuer)",
  "function passkeys(address) view returns (bytes32 x, bytes32 y)",
  "function passkeyAddress(bytes32 x, bytes32 y) pure returns (address)",
  "function registerPasskey(bytes32 x, bytes32 y) returns (address issuer)",
  "function verifyPasskey(bytes32 digest, bytes signature, bytes32 x, bytes32 y) view returns (bool)",
  "function proposeOwner(address newOwner)",
  "function acceptOwner()",
  "function extendLine(address merchant, uint128 newLimit, uint64 newExpiresAt)",
  "function closeLine(address merchant)",
  "function redeem((address merchant, uint256 amount, bytes32 voucherId, uint64 issuedAt, uint64 lineId, uint64 validAfter, uint64 validBefore) v, bytes signature)",
  "function redeemBatch((address merchant, uint256 amount, bytes32 voucherId, uint64 issuedAt, uint64 lineId, uint64 validAfter, uint64 validBefore)[] vs, bytes[] signatures) returns (uint256 settled)",
  "function agentPaymentDigest((address payee, bytes32 nameHash, uint256 amount, bytes32 ref, uint64 validAfter, uint64 validBefore) p) view returns (bytes32)",
  "function payBySig((address payee, bytes32 nameHash, uint256 amount, bytes32 ref, uint64 validAfter, uint64 validBefore) p, bytes signature) returns (uint256 requestId)",
  "function payBySigBatch((address payee, bytes32 nameHash, uint256 amount, bytes32 ref, uint64 validAfter, uint64 validBefore)[] ps, bytes[] signatures) returns (uint256 settled)",
  "event Paid(address indexed payee, uint256 amount, bytes32 indexed ref, address indexed by)",
  "event ApprovalRequested(uint256 indexed id, address indexed payee, uint256 amount, bytes32 ref)",
  "event RequestApproved(uint256 indexed id)",
  "event RequestRejected(uint256 indexed id)",
  "event PausedSet(bool paused)",
  "event PayeeSet(address indexed payee, bytes32 nameHash, uint128 dailyCap, bool active)",
  "event AgentSet(address indexed agent, bool allowed)",
  "event PolicySet(uint128 maxPerPayment, uint128 dailyCap, uint128 approvalThreshold)",
  "event OwnerChanged(address indexed owner)",
  "event Deposited(address indexed from, uint256 amount)",
  "event Withdrawn(address indexed to, uint256 amount)",
  "event LineOpened(address indexed merchant, address indexed issuer, uint64 indexed lineId, uint256 limit, uint64 expiresAt, address by)",
  "event LineExtended(address indexed merchant, uint64 indexed lineId, uint256 limit, uint64 expiresAt, address by)",
  "event LineClosed(address indexed merchant, uint64 indexed lineId, uint256 released)",
  "event VoucherRedeemed(address indexed merchant, uint64 indexed lineId, bytes32 indexed voucherId, uint256 amount, address submitter)",
  "event OwnerProposed(address indexed pendingOwner)",
  "event LinePolicySet(uint128 maxPerLine, uint128 maxAgentReserved, uint64 maxDuration)",
  "event MerchantSet(address indexed merchant, bool allowed)",
  "event IssuerSet(address indexed issuer, bool allowed)",
  "event PasskeyRegistered(address indexed issuer, bytes32 x, bytes32 y)",
  "event IssuerRevoked(address indexed issuer)",
  "event PaymentRelayed(bytes32 indexed ref, address indexed agent, address indexed relayer, uint256 requestId)",
  "event SettlementRejected(bytes32 indexed key, bytes4 errorSelector)",
  "error NotOwner()",
  "error NotPendingOwner()",
  "error RequestExpired(uint256 id)",
  "error BadMerchant()",
  "error WrongLine(uint64 lineId, uint64 current)",
  "error MerchantNotApproved(address merchant)",
  "error IssuerNotApproved(address issuer)",
  "error OverAgentLineLimit(uint256 limit, uint256 max)",
  "error OverAgentReserve(uint256 wouldReserve, uint256 max)",
  "error LineTooLong(uint64 expiresAt, uint64 max)",
  "error NotAgentLine(address merchant)",
  "error NotAgent()",
  "error Paused()",
  "error ZeroAmount()",
  "error ZeroAddress()",
  "error UnknownPayee(address payee)",
  "error PayeeNameMismatch(address payee)",
  "error RefAlreadyUsed(bytes32 ref)",
  "error OverPerPaymentCap(uint256 amount, uint256 cap)",
  "error OverDailyCap(uint256 wouldSpend, uint256 cap)",
  "error OverPayeeDailyCap(uint256 wouldSpend, uint256 cap)",
  "error InsufficientFree(uint256 amount, uint256 free)",
  "error NotPending(uint256 id)",
  "error LineActive(address merchant)",
  "error LineNotOpen(address merchant)",
  "error LineExpired(address merchant)",
  "error BadExpiry()",
  "error LineCannotShrink()",
  "error WrongIssuer(address signer)",
  "error BadPasskey()",
  "error BadPasskeySignature()",
  "error VoucherAlreadyUsed(bytes32 voucherId)",
  "error OverLine(uint256 wouldRedeem, uint256 limit)",
  "error NotYetValid(uint256 validAfter)",
  "error Expired(uint256 validBefore)",
  "error RevokedIssuer(address issuer)",
  "error LengthMismatch()",
  "error OnlySelf()",
]);

/** EIP-712 types of a QAgent voucher. Domain: { name: "QAgentVault", version: "1", chainId, verifyingContract: vault }. */
export const voucherTypes = {
  Voucher: [
    { name: "merchant", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "voucherId", type: "bytes32" },
    { name: "issuedAt", type: "uint64" },
    { name: "lineId", type: "uint64" },
    { name: "validAfter", type: "uint64" },
    { name: "validBefore", type: "uint64" },
  ],
} as const;

/** EIP-712 types of a payment an agent key signs offline (QAgentVault.payBySig). Same domain as vouchers. */
export const agentPaymentTypes = {
  AgentPayment: [
    { name: "payee", type: "address" },
    { name: "nameHash", type: "bytes32" },
    { name: "amount", type: "uint256" },
    { name: "ref", type: "bytes32" },
    { name: "validAfter", type: "uint64" },
    { name: "validBefore", type: "uint64" },
  ],
} as const;

export function voucherDomain(chainId: number, vault: Hex) {
  return { name: "QAgentVault", version: "1", chainId, verifyingContract: vault } as const;
}

/** The fields of a voucher that are signed, in the shape of `voucherTypes` (and the vault's Voucher struct). */
export function voucherMessage(v: {
  merchant: Hex;
  amount: bigint;
  voucherId: Hex;
  issuedAt: number;
  lineId: number;
  validAfter: number;
  validBefore: number;
}) {
  return {
    merchant: v.merchant,
    amount: v.amount,
    voucherId: v.voucherId,
    issuedAt: BigInt(v.issuedAt),
    lineId: BigInt(v.lineId),
    validAfter: BigInt(v.validAfter),
    validBefore: BigInt(v.validBefore),
  };
}

/** Request status codes as stored on-chain. */
export const REQUEST_STATUS = ["none", "pending", "approved", "rejected"] as const;

/** A pending approval can be approved for this long (QAgentVault.APPROVAL_TTL), then it lapses. */
export const APPROVAL_TTL_SECONDS = 7 * 86400;

/**
 * Payee names are compared on-chain by hash, so the owner (registering) and the agent (reading an
 * invoice) must normalise them the same way: trim, collapse whitespace, upper-case.
 */
export function normalizePayeeName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase();
}

export function payeeNameHash(name: string): Hex {
  return keccak256(stringToHex(normalizePayeeName(name)));
}

/** Invoice references become bytes32 on-chain: the keccak of the trimmed, upper-cased reference. */
export function invoiceRefHash(ref: string): Hex {
  return keccak256(stringToHex(ref.trim().toUpperCase()));
}

/** A random bytes32, for voucher ids. */
export function randomId(): Hex {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}
