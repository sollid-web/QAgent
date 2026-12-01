import { keccak256, parseAbi, stringToHex, toHex, type Hex } from "viem";

/** ABI of contracts/src/QAgentVault.sol (the parts the agent, signer and web app use). */
export const qagentVaultAbi = parseAbi([
  "function token() view returns (address)",
  "function owner() view returns (address)",
  "function paused() view returns (bool)",
  "function policy() view returns (uint128 maxPerPayment, uint128 dailyCap, uint128 approvalThreshold)",
  "function isAgent(address) view returns (bool)",
  "function payees(address) view returns (bytes32 nameHash, uint128 dailyCap, bool active)",
  "function refUsed(bytes32) view returns (bool)",
  "function spentOnDay(uint256) view returns (uint256)",
  "function free() view returns (uint256)",
  "function reserved() view returns (uint256)",
  "function requestCount() view returns (uint256)",
  "function getRequest(uint256 id) view returns ((address payee, uint128 amount, uint64 createdAt, uint8 status, bytes32 ref))",
  "function lines(address) view returns (address issuer, uint64 expiresAt, uint128 limit, uint128 redeemed)",
  "function voucherUsed(address merchant, bytes32 voucherId) view returns (bool)",
  "function voucherDigest((address merchant, uint256 amount, bytes32 voucherId, uint64 issuedAt) v) view returns (bytes32)",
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
  "function openLine(address merchant, address issuer, uint128 limit, uint64 expiresAt)",
  "function extendLine(address merchant, uint128 newLimit, uint64 newExpiresAt)",
  "function closeLine(address merchant)",
  "function redeem((address merchant, uint256 amount, bytes32 voucherId, uint64 issuedAt) v, bytes signature)",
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
  "event LineOpened(address indexed merchant, address indexed issuer, uint256 limit, uint64 expiresAt)",
  "event LineClosed(address indexed merchant, uint256 released)",
  "event VoucherRedeemed(address indexed merchant, bytes32 indexed voucherId, uint256 amount, address submitter)",
  "error NotOwner()",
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
  "error VoucherAlreadyUsed(bytes32 voucherId)",
  "error OverLine(uint256 wouldRedeem, uint256 limit)",
]);

/** EIP-712 types of a QAgent voucher. Domain: { name: "QAgentVault", version: "1", chainId, verifyingContract: vault }. */
export const voucherTypes = {
  Voucher: [
    { name: "merchant", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "voucherId", type: "bytes32" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

export function voucherDomain(chainId: number, vault: Hex) {
  return { name: "QAgentVault", version: "1", chainId, verifyingContract: vault } as const;
}

/** Request status codes as stored on-chain. */
export const REQUEST_STATUS = ["none", "pending", "approved", "rejected"] as const;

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
