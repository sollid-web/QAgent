// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {QAgentVault} from "../src/QAgentVault.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Deploys QAgentVault.
///   - Aevum testnet and `make fork`: uses the real tUSD8.
///   - `make anvil` (31337) only: deploys MockUSD8 and mints 100 to the vault.
///   Env (all optional):
///     OWNER       vault owner (default: the deployer)
///     AGENT       agent address to allow right away (only when OWNER is the deployer)
///     MAX_PER_PAYMENT, DAILY_CAP, APPROVAL_ABOVE   in tUSD8 base units (6 decimals)
///     WEBAUTHN_ORIGIN, WEBAUTHN_RP_ID   exact web origin and relying-party ID
///   Defaults are small on purpose: the Discord faucet gives 5 tUSD8.
///
///   make deploy-vault-local
///   make deploy-vault-aevum ACCOUNT=deployer AGENT=0x…
contract DeployVault is Script {
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 constant ANVIL_CHAIN = 31337;

    function run() external returns (QAgentVault vault, address token) {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        address owner = vm.envOr("OWNER", deployer);
        address agent = vm.envOr("AGENT", address(0));
        QAgentVault.Policy memory p = QAgentVault.Policy({
            maxPerPayment: uint128(vm.envOr("MAX_PER_PAYMENT", uint256(2e6))),
            dailyCap: uint128(vm.envOr("DAILY_CAP", uint256(3e6))),
            approvalThreshold: uint128(vm.envOr("APPROVAL_ABOVE", uint256(1e6)))
        });
        string memory webAuthnOrigin = vm.envOr(
            "WEBAUTHN_ORIGIN",
            block.chainid == ANVIL_CHAIN ? "http://localhost:3000" : "https://qagent-testnet.vercel.app"
        );
        string memory webAuthnRpId = vm.envOr(
            "WEBAUTHN_RP_ID", block.chainid == ANVIL_CHAIN ? "localhost" : "qagent-testnet.vercel.app"
        );

        bool mock;
        if (AEVUM_TUSD8.code.length > 0) {
            token = AEVUM_TUSD8;
        } else {
            require(
                block.chainid == ANVIL_CHAIN,
                "tUSD8 not found on this chain. Check the RPC (Aevum testnet is 44005)."
            );
            token = address(new MockUSD8());
            mock = true;
        }
        vault = new QAgentVault(IERC20(token), owner, p, webAuthnOrigin, webAuthnRpId);
        if (mock) MockUSD8(token).mint(address(vault), 100e6);
        if (agent != address(0) && owner == deployer) vault.setAgent(agent, true);
        vm.stopBroadcast();

        console.log("chainId     ", block.chainid);
        console.log("token       ", token);
        console.log("owner       ", owner);
        console.log("WebAuthn origin", webAuthnOrigin);
        console.log("WebAuthn RP ID ", webAuthnRpId);
        console.log("QAgentVault ", address(vault));
        console.log("deploy block", block.number);
    }
}
