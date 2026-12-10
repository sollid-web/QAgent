// The one place that names the live contracts on Aevum testnet. The web app, the proof scripts and
// judge-preflight.sh all read it. scripts/upgrade-vault.sh and scripts/deploy-session-account.sh
// rewrite these lines after a deploy, so keep one constant per line.
import type { Address } from "viem";

export const LIVE_VAULT: Address = "0x73B544DB97Cd5D0941f88BE9aF2d636A54945B19";
export const LIVE_VAULT_BLOCK = 5361632;
export const LIVE_VAULT_VERSION = 5;
/** QAgentSessionAccount. Its vault is fixed at deploy, so every new vault needs a new one. */
export const LIVE_SESSION_ACCOUNT: Address = "0x789bbb3BF73aA518AD20ce3C8B724A61E49a24D2";
