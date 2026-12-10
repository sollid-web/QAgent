# Aevum Builder Challenge #1 (QDay × DoraHacks): Competitive Landscape and Where QAgent Can Win

> **Update, 10 Dec 2026. Do not judge QAgent from the research below.** It was written before the public repo caught up, against an earlier and smaller field. Live QAgent leads with offline vouchers against reserved merchant credit. Vault v4 is source-verified. ERC-4337 session keys go through QDay's bundler. Sixteen refusals are mined transactions. The red team is 18 poisoned invoices and 0 paid. Notes in this file that say "work in progress", "not deployed", "no ERC-4337" or "28 agent tests" are stale. Use [README.md](README.md) and [JUDGING.md](JUDGING.md). The attached roster of ~100 builds does not change the lane: capped agent keys and exact-amount invoice links are crowded; reserved offline credit is not.


QAgent is up against a large field, likely 50+ public entries, and that field has piled into one idea: "an AI agent pays tUSD8 through an on-chain vault with spend caps, Confirmation of Payee and a kill switch." To win, QAgent has to lead with what nobody else combines: offline voucher payments, reserved merchant credit lines, and an AI payments agent that has been red-teamed. Its most visible weak spot today is presentation and evidence, not features.

## TL;DR
- **The field.** The competition is crowded and has converged on one pattern. At least 30 public GitHub repos target the Native AI Assistants, Confirmation of Payee and Invoice Payments tracks with near-identical "agent vault + caps + CoP" designs. Crowdfunding, Payroll and especially Digital Ownership are thin. Only Bridgewise competes with QAgent on offline payments, and no entry does true credit or lending.
- **The strongest rivals.** These are the entries with deep, evidenced Aevum integration:
  - Allowance: ERC-4337, ML-DSA-65 owner signatures verified on-chain, x402, tUSD8 paymaster, MCP server.
  - Cleared: published agent private key, 103 Foundry + 314 Vitest tests, live app and videos, 8/8 on-chain attack refusals.
  - PayeeGuard: QDay bundler, gas paid in tUSD8.
  - Aevum Clearing House: 6,120 agent payments netted into 7 on-chain transactions.
  - Signatory: ML-DSA-65 spending key verified on-chain.
  - Bridgewise: offline P-256 vouchers with on-chain settlement proof.
- **What QAgent should do before Dec 11 08:00 UTC.** Remove the "Work in progress" label. Add a DoraHacks BUIDL link and a JUDGING.md that maps the seven criteria. Publish explorer-linked transactions for every claim, including the red-team refusals as reverted transactions. Ship a 2–3 minute video, and frame QAgent as the only entry that pays merchants when the network drops, backed by reserved credit. If time allows, add one QDay-native primitive (bundler or session key or paymaster) to close the gap on "Technical quality and platform integration".

## Key Findings

### Official hackathon details
- **Format.** Free and online. Solo or teams of 2–4. Build window Nov 16 – Dec 11, 2026. Submissions close **Dec 11, 08:00 UTC** (16:00 HKT).\[1\] Judging runs Dec 12–14. **Demo Day is Dec 15, 06:00 UTC**: the top 5 present a 3–5 minute live demo on a video call.\[2\] At least one team member must attend live; a pre-recorded video can't replace attendance.\[1\]
- **Prizes.** $1,500 USDT in total: **1st $800, 2nd $500, 3rd $200**.\[2\] There is **no per-track prize split**. Tracks are thematic only and every entry competes for the same three places. Participants also get a "fast track" into the QDay mainnet builder program. The DoraHacks listing says this comes "ahead of QDay's mainnet launch in February", while qday.io says mainnet is "scheduled for Q1 2027".
- **Tracks.** The official list: Invoice Payments, Payroll and Vesting, Crowdfunding, Confirmation of Payee, Decentralized Payments, Digital Ownership, Native AI Assistants, "or another business payment tool".\[1\] Neither the qday.io page nor the DoraHacks summary gives longer official descriptions of the tracks.
- **Submission requirements:**
  - A public GitHub repo\[1\]
  - Evidence of Aevum/QDay integration (smart contracts, ERC-8004, QDay dapps)\[2\]
  - A live deployment (working demo, prototype UI, or Docker image)\[1\]
  - Project documentation (problem, architecture, core workflows, tech used)\[1\]
  - No malicious code\[3\]

  The DoraHacks intro also asks for "a smart contract, a simple interface or script, verified source code, and a short demo".\[2\]
- **On-chain rules.** All settlement must happen on Aevum testnet. Settlement on Base doesn't count.\[4\] Core building must happen inside the build window. Boilerplate and starter-kit code are allowed with credit. Bolting tUSD8 onto an existing product doesn't count.\[1\]
- **Judging (100 points across seven criteria):**

| Criterion | Points | What judges look for (official wording, condensed) |
|---|---|---|
| Innovation and originality | 20 | "Distinct, non-derivative approach that goes beyond standard templates, sample tracks, and existing hackathon submissions"; "creative agentic mechanics"\[3\] |
| User experience and presentation | 15 | Clean, responsive onboarding, plain-language errors, a confident pitch\[3\] |
| Technical quality and platform integration | 15 | "Deep, correct adoption of native platform tooling, including smart accounts, scoped session keys, spending limits, and identity primitives"; tested code, retries, async confirmations\[3\] |
| Real-world utility | 15 | Workflow fit, real demand, monetization and path to mainnet\[3\] |
| Safety, trust and controls | 15 | Least privilege, session expiry, spend caps against compromised keys, runaway spending and prompt injection; instant revocation; on-chain audit trail\[3\] |
| Demo clear and well-structured | 10 | Reproducible walkthrough including agent actions and edge cases; visible tx hashes and explorer links\[3\] |
| Documentation | 10 | README with flowcharts, env vars, testnet addresses, reproduction steps; integration depth, known constraints, roadmap\[3\] |

- **Chain facts.** Aevum testnet is chain 44005, RPC rpc-test.qday.info (HTTPS only), explorer explorer-test.qday.info.\[5\]\[6\] tUSD8 is at 0x456569838f1d43009A91ebA4263147Afd7233483 (6 decimals, EIP-2612 and EIP-3009).\[5\]\[7\] The EVM is Shanghai, with no MCOPY or TSTORE.\[8\]\[9\]\[10\] The Discord faucet gives 1 tQDAY + 5 tUSD8 once per account.\[11\]\[12\]
- **Judges and sponsors.** No named judges were published on the pages reviewed. QDay is a product of PQA Labs.\[1\] Support runs through the QDay Discord's Builder Challenge channels, Monday to Friday, 10:00–18:00 HKT.\[12\]\[13\]
- **Public discussion.** QDay's @QDayOfficial post at 4:23 AM on Nov 9, 2026 announced the challenge ("Aevum Builder Challenge #1 is now on DoraHacks… $1,500 in USDT prizes. Free and online, solo or teams of 2 to 4.") and showed 389 views when indexed. It appeared in the DoraHacks newsletter (November 2026, Issue III).\[14\] An aggregator mirrored a builder write-up from Aevum Clearing House.\[15\] I found no QDay blog post or official post highlighting individual submissions.

### Platform contradictions worth knowing
- **ERC-8004.** Several entrants (AgentPay, PayRail, Per-Second Stream, Aevum Pay/skydrop) quote the starter kit as saying QDay's ERC-8004 registry is "still in internal testing and not open for this challenge".\[8\]\[16\]\[17\]\[18\] Cleared says no canonical ERC-8004 registry is deployed on Aevum.\[19\] AevumStream, however, claims a live binding to a "QDay Aevum Live ERC-8004 Identity Registry 0x4Aa5…Ba6b",\[20\] and Allowance ships its own ERC-8004 registries.\[21\] Treat ERC-8004 as contested: an entry that uses it is a differentiator only if it really works on-chain.
- **Paymaster and x402.** QDay's homepage roadmap says: "Phase 1.5: the modular Polygon CDK upgrade, x402 facilitator and stablecoin paymaster are live on Aevum Testnet, with mainnet in Q1 2027." Some entrants write that no tUSD8 paymaster exists yet. SpendShield says "There's no tUSD8 paymaster yet, so the account holds a little tQDAY for its own gas". Warrant says "a bundler answers at https://bundler.qday.info; there is no paymaster". Paddy says QDay's "bundler, paymaster and SDK aren't published for testnet yet, so Paddy ships its own: PaddyPaymaster". Others (PayeeGuard, Allowance) demonstrate gas paid in tUSD8 through their **own** paymaster on QDay's ERC-4337 EntryPoint/bundler.\[21\]\[22\] This gap is an opening: a working QDay-native integration is clearly being rewarded in the criteria and is still rare.
- **Explorer verification.** Several READMEs say contract verification on the Aevum explorer isn't available.\[11\]\[23\]\[24\] Cleared, by contrast, reports its three contracts as verified (solc 0.8.28, Shanghai),\[19\] and PayRail says "source verified".\[18\] Verifying contracts is achievable and visible to judges: SpendShield lists "verified source", Warrant's vault is "(source-verified)", and Paddy documents the flags "--verifier blockscout --verifier-url https://explorer-test.qday.info/api".

### Visibility limits (read before relying on this list)
The DoraHacks BUIDL gallery (dorahacks.io/hackathon/qday/buidl) and the individual BUIDL pages could not be loaded by my tools. **I could not capture vote or like counts, official track tags, or the full roster.** The competitor list below is rebuilt from public GitHub READMEs that self-identify as Aevum Builder Challenge #1 entries, plus BUIDL IDs those READMEs or posts cite. A repo existing doesn't prove it was submitted, and some submitted BUIDLs may have no public repo. Open the gallery in a browser to confirm.

## Details: Competitor Profiles

### Tier 1: strongest, most evidenced entries

**Cleared (Stylenexy/cleared)**
- **BUIDL:** dorahacks.io/build/52160\[19\]
- **Track and team:** Native AI Assistants; solo (Dex Bennett, Yogyakarta).\[19\]
- **Angle:** accounts payable for DAOs. The treasury approves the month's bills once, and an AI "Clerk" pays each one on its due date. The ClearedBook contract pays only when vendor, address, amount, invoice hash and due date all match. As a stunt, the agent's private key is published.\[19\]
- **On-chain:**
  - ClearedBook 0x7d19730e3B63EA748A1741BA99A2E94A3D4a6f74 (block 4462383; 7 approved bills, 2 tUSD8 deposited, 1 tUSD8 daily limit)\[19\]
  - PayeeRegistry 0xaD297045…74e1D\[19\]
  - v1 ClearedVault 0x8FBA7dd6…d13c\[19\]
  - All verified on the explorer.\[19\]
  - Clerk's first live payment: 0.25 tUSD8 on Nov 30. Key revoke and re-grant transactions are published.\[19\]
  - 8 of 8 attacks with the public key were refused on-chain.\[19\]
- **Quality:**
  - 103 Foundry tests (including invariants) plus 314 Vitest tests, run in CI.\[19\]
  - In its own testing, the live model was fooled by a poisoned invoice 2 of 55 times, and the contract refused both payments.\[19\]
  - Live app: cleared-ecru.vercel.app.\[19\]
  - Videos: youtu.be/RFNzl3zuJVk (2 min) and a v1 video. The README notes a new video is "pending".\[19\]
  - The README maps its own "Eight judging criteria" (it adds an Ecosystem row to the official seven) to evidence, and states its limits honestly: "No Kernel session keys; not the canonical ERC-8004 registry (none deployed on Aevum)", and no users yet.
- **Assessment:** very polished, and the closest conceptual rival to QAgent's "agent can't be talked into paying the wrong person" pitch.

**Bridgewise Aevum Pay (Lorapay-Bridgewise/bridgewise-aevum-pay)**
- **BUIDL, track, team, video:** no BUIDL link, track label or team size in the README. It has a DEMO_SCRIPT, shot list and narration file, but no video URL.\[25\]
- **Angle:** tUSD8 payments that go through "when the payer has no signal". An Android phone creates a P-256 key in Android Keystore. The owner registers it with a per-payment cap, a daily cap and an expiry.\[25\] The phone signs vouchers offline, they are relayed over the Bridgewise Mesh (Bluetooth), and an agent settles them to OfflineVault, paying gas in exchange for a tUSD8 fee.\[25\]
- **On-chain:**
  - OfflineVault 0x5E6f3d12AaeB6732840432D19BCc26a35e0F0184\[25\]
  - PayeeRegistry 0xE1d0b5A2…b45F (block 3907155)\[25\]
  - A full proof chain from Nov 20: transfer, deploy, approve, deposit 3 tUSD8, open P-256 session, settle a P-256-signed 1 tUSD8 voucher.\[25\]
- **Quality:**
  - 119 tests (34 Foundry, 37 Vitest, 48 Jest).\[25\]
  - Live agent at agent.lorapay.io; React Native Android app.\[25\]
  - Settlement costs about 376k gas because Aevum has no P-256 precompile.\[25\]
  - Weaknesses: the mesh SDK is a prebuilt, obfuscated, proprietary AAR, which is awkward under "open-source code" and the originality rule. The repo has 11 commits and 0 stars.\[25\]
- **Assessment:** QAgent's only direct rival on offline payments. Technically real, weaker on presentation.

**Allowance (noegng/Allowance)**
- **BUIDL, track, team:** none visible.
- **Angle:** an invoice-paying agent "under control". Raising limits, adding suppliers or approving a look-alike payee requires the owner's usual key **and an ML-DSA-65 signature verified on Aevum**.\[21\]
- **Built and on-chain:**
  - Guarded ERC-4337 account\[21\]
  - On-chain Verification of Payee over ERC-8004\[21\]
  - x402 payments with gas paid in tUSD8 by a paymaster\[21\]
  - CLI and MCP server\[21\]
  - 160-invoice bench\[21\]
  - 45 Foundry + JS tests\[21\]
  - Owner rule change with both keys costs about 1.84M gas (tx 0x2518c843…).\[21\]
- **Assessment:** probably the deepest platform-integration story in the field. It hits nearly every phrase in criterion 5 plus QDay's post-quantum narrative.

**PayeeGuard (emilhuseyn/aevum-qday)**
- **Angle:** Confirmation of Payee for stablecoin invoices. AI agents pay through scoped ERC-4337 session keys, operations go through **QDay's own bundler (bundler.qday.info)**, and gas is paid in tUSD8 via its own paymaster, so the payer holds no tQDAY.\[22\]
- **On-chain:** live transactions for the invoice payment, smart-account deployment with a session grant, and an agent payment via the bundler.\[22\]
- **Notable:** it found the bundler in qday-io/qday-bundler, where it was "not yet in the docs".\[22\]
- **Assessment:** strong criterion-5 fit.

**Aevum Clearing House (codeswithroh/aevum-clearing-house)**
- **Angle:** multilateral netting for agent-to-agent x402 payments using signed cumulative vouchers and an ERC-8004-style identity registry.\[26\] It reports that 6,120 payments between 6 agents (16.85 tUSD8 gross) settled in **7 on-chain transactions moving 0.80 tUSD8**, about 100× less gas than per-call settlement. Those figures were measured on a fork of Aevum.\[15\]
- **Notable:** it includes JUDGING.md (criteria-to-evidence map) and SECURITY.md.\[26\] Its write-up was mirrored by an aggregator, which is the only third-party coverage of any entry I found.\[15\]
- **Assessment:** the most novel "agentic payment primitive" in the field, which plays directly to the 20-point originality criterion.

**Signatory (a252937166/signatory)**
- **Angle:** a tUSD8 business payment account whose **spending key is ML-DSA-65, verified on-chain**\[27\] (eth-act/ml-dsa-fv verifier at 0x3066c6ff…9919). "Approve three supplier bills with one post-quantum signature."\[27\]
- **Quality:** 40 contract tests signed with real ML-DSA-65 keys. Each signature check costs about 3.71M gas. It is honest that only the spending authority is post-quantum.\[27\]
- **Assessment:** the purest post-quantum play, aligned with QDay's brand.

### Tier 2: solid agent-safety and CoP entries (the crowded core)

| Project (GitHub) | BUIDL | Angle and what's built | Evidence on Aevum | Polish notes |
|---|---|---|---|---|
| Paddy (doomsday0965/paddy) | n/a | AI payments clerk with on-chain limits; PayeeRegistry with Match/NameMismatch/Suspended and "walletRecentlyChanged"; iPhone PWA chat and approvals; invoice text treated as data (prompt-injection safe); Docker\[28\] | Deployed Nov 16; receipt #1 0.0997 tUSD8 + 0.0003 fee; CoP Match shown\[28\] | **Closest feature overlap with QAgent** (phone approvals, CoP, invoice-reading agent) |
| Jatah (muhamadrizki025/jatah) | n/a | "Give your AI agent an allowance, not your wallet": on-chain mandates + x402 pay-per-request; tracks AI, CoP, Decentralized Payments\[29\] | Prompt-injection payment **reverted on Aevum** with SpendRejected(PayeeNotAllowed); pause/unpause txs; evidence JSON\[29\] | Strong demo of attack → on-chain refusal |
| ImmuneVault (LeDenti/antitout-aevum) | n/a | Caps, quarantine, escrow; every agent act sealed with off-chain ML-DSA-65 and chained on-chain\[30\] | Measured on Aevum Nov 21: attacker got 0.00 tUSD8; 19/19 seals cross-verified with liboqs\[30\] | Creative "immune system" framing |
| AegisPay (aishwaryanevrekar/aegispay) | n/a | Smart account, ERC-8004 identity, scoped session keys, human single-use approval for large payments, kill switch\[31\] | "Live results on Aevum" section\[31\] | Heavy hashtag/SEO README\[31\] |
| AevumGuard (muradcift/aevum-guard) | n/a | Treasury + spend policy firewall for agents; tracks AI, CoP, Decentralized Payments\[32\] | Contract 0x4E5Ed4Dc…851e; deploy block 3685765; live app aevum-guard.vercel.app\[32\] | Uses starter-kit getLogsChunked; fork tests\[32\] |
| Clearway (cecon123/clearway) | n/a | Agent/team treasury: session keys, rolling caps, CoP handles, EIP-3009 deposits, kill switch\[33\] | Three live receipt txs (INV-CW-1001…1003)\[33\] | Clean manifest |
| SpendShield (macjayz/spendshield) | n/a | Scoped revocable allowance; agent can be a ZeroDev Kernel v3.1 smart account via QDay's bundler\[34\] | Kernel account paying via bundler "proven on Aevum"\[34\] | Good PQ-readiness narrative |
| Kar trust layer (sjgant80-hub/kar-paid-on-proof) | n/a | ERC-8004 agent pays only for DocDec-verified work via a capped session key | Testnet deployment table\[35\] | Niche "pay on proof" angle |
| AgentPay (andiPangeranm142/agentpay) | n/a | Autonomous bill payments; v2/v3 vaults with CoP and per-payee caps\[16\] | Native AI Assistants track; documents platform status\[16\] | Mid-polish |
| AgentPay (masboyalexandria/aevum-agentpay) | dorahacks.io/build/51864 | Agent payments vault | Vault 0xa955AbFF…7B33; submitted Nov 25, "Under Review"\[36\] | n/a |
| AgentPayments (ViniRChaves/aevum-agent-payments) | dorahacks.io/build/51924\[37\] | EIP-712 mandates, scope-restricted session keys, hard caps, anti-prompt-injection guard that simulates before signing (Portuguese README)\[37\] | 0.50 tUSD8 session-key payment, block 4119617\[37\] | Submitted Nov 25\[37\] |
| Quarries (0xAceBit/quarries) | dorahacks.io/build/53516 | Native AI Assistants entry | quarries.vercel.app; video youtu.be/SKqYTXJGuSw | "Under Review"\[7\] |
| Aevumaegis (oboobotenefiok/aevumaegis) | n/a | Behavioral circuit breaker that freezes a compromised agent session key, with forensic commitment | Shell demo of THROTTLED/FROZEN states\[38\] | Interesting but thin UI |
| Brake (edycutjong/brake) | n/a | Pre-signed stop-payments: agent can **cancel** EIP-3009 payments before payday but can't make one | Fork today, live "pending"\[39\] | Original inversion of the agent's role |
| PaySure Agent, AevumGuardPay, PayGuard (666Crypro), AgentPocket, Proof-Gated Payee, Aevum Agent Escrow, AgentEscrow Pay, ScopedPay, QDay TrustPay V3 | mostly n/a | Variations on capped agent + CoP + escrow | Varies; ScopedPay says "not yet deployed"\[40\] | Largely derivative of the same template |

### Tier 3: invoice, checkout and payment-link entries (most crowded track)
- **Payment-link, checkout and invoice entries:**
  - AevumPay (yektzy; deployed Dec 1; 27 unit + 5 fork tests; Invoice Payments with an AI demo)\[41\]
  - AevumPay (@Uyekt23; BUIDL dorahacks.io/build/52876; aevumpay-mu.vercel.app; video youtu.be/qVE79WeZlBU)\[42\]
  - PayRail (contract 0x9545490B…c417, "source verified", deployed Dec 4)\[18\]
  - AevumPay Links (memo encoded in the 4 spare micro-decimals; wallet held 0 tUSD8 at last check)\[6\]
  - Aevum PayLink (Goatleaf12)\[43\]
  - PayLink (satriayusuf; "TBD — pending deploy")\[44\]
  - Aevum Pay (ZQ051031; Docker plus a local Anvil demo)\[45\]
  - Aevum Pay (Ibnu3456787; 2:03 video; three paid demo invoices)\[46\]
  - Aevum Pay escrow with agent caps (skydrop1711; live testnet E2E)\[8\]
  - AevumPay escrow (Tiannuryadins)\[47\]
  - AevumPay (devbox-zero-ops)\[48\]
  - AevumPay gasless CoP + milestone (minorCoder; v1.0.0 release)\[49\]
  - Aevum Payables Agent (contract 0x3364c82d…98d3C, deployed Dec 2)\[11\]
  - Aevum Pay Agent (zero-dependency agent CLI; 41 tests)\[50\]
  - AgentPay Invoice (BUIDL dorahacks.io/build/52278; video; 20 tests)\[51\]
  - PayGuardEscrow (BUIDL dorahacks.io/build/52221; 14 tests)\[52\]
  - PayReceipt\[24\]
  - InvoiceCheckout\[12\]
  - LDN Invoice Guard (BUIDL #51645, "under organizer review"; 18 tests; 2m35s video)\[53\]
  - Clearname\[54\]
  - Clearbill\[55\]
  - Payee Check (aevum-payee-check.vercel.app)\[56\]
  - PayShield\[57\]
  - AevumCoP (Rust workspace)\[58\]
  - Signet (off-chain ML-DSA invoice verification; signet-pink.vercel.app)\[59\]
  - SealPay (vendor ML-DSA-44 invoice signatures **verified on-chain**)\[10\]
  - PQ PayGuard (quantum-exposure-scored escrow)\[60\]
- **Assessment:** many of these share the name "AevumPay/Aevum Pay" and reuse the starter kit's Checkout pattern. Judges will see them as derivative, which is exactly what the originality criterion penalizes.

### Other tracks
- **Decentralized Payments / agent commerce:**
  - AevumPay metered agent payments (Chichuzxy; live app chichuzxy.github.io/aevum-pay; contract 0x6728d94b…3abe; x402 + 4337 session key; payer signs EIP-3009 offline)\[61\]
  - Undo Pay (refundable checkout with instant merchant payout through an AdvancePool)\[62\]
  - AutoTasker Hub (x402 pay-per-request data API at autotasker-hub.vercel.app)\[63\]
  - AutoRail (live "Run live" agent demo with abuse caps)\[64\]
  - Aevum Commerce Runtime (DoraHacks builder "Anand": buyer-approved agent purchases with merchant fulfillment)\[65\]
  - AevumEscrow (milestone escrow; GitHub Pages site)\[66\]
  - StablePay (solo escrow)\[67\]
  - RelayPay (contract 0x2E98ceB8…7196, deployed Nov 20)\[68\]
- **Payroll and Vesting (moderate):**
  - StreamPay (koomboecha; payroll agent)\[69\]
  - StreamPay (kaksv)\[70\]
  - GIMBLOCKCHAIN StreamPay AI (AI-authorized streams; Hardhat + React)\[71\]
  - Per-Second Freelancer Stream (36 tUSD8 stream verified; demo video "TODO")\[17\]
  - PayStream (cliff + linear streams, AI operator under caps)\[72\]
  - AevumStream (streaming payroll + ERC-8004 CoP; claims a live ERC-8004 registry)\[20\]
  - DoraHacks' Builds page also lists "Salary streaming in tUSD8 on Aevum" and "Agent-operated recurring tUSD8 subscriptions".\[73\]
- **Crowdfunding (moderate, with some originality):**
  - SummitPay (gasless pledges; 9 fork tests on real tUSD8)\[9\]
  - Eranos (all-or-nothing signed pledges; deployed 0xA23288e8…FACa, block 4666823)\[74\]
  - AevumFund (yektzy/aevumfund; "Track: Crowdfunding"; "52 unit tests + 7 fork tests green (real tUSD8)"; "Deployed 5 Dec 2026")
  - Biu Wui 標會 (Hong Kong-style bid-for-the-pot savings circle; live app with gasless relayer and a "secretary bot"; contracts verified)\[75\]
  - TrustCircle (rotating savings)\[76\]
  - Stableon ProofCrowd\[77\]
- **Digital Ownership (thinnest):** only Stableon ProofCrowd (transferable ProofPass NFT carrying royalties and refund rights) and Keyturn (digital-goods checkout minting a non-transferable receipt) claim it, and both list it as a secondary track.\[77\]\[78\]
- **Credit, lending, BNPL:** **none found.** The closest are QAgent's reserved merchant credit lines and Undo Pay's merchant AdvancePool.

### QAgent as it appears publicly (excluded from the competitor list)
- **Repo, track, BUIDL:** sollid-web/QAgent. Self-declared track: Native AI Assistants (and Decentralized Payments).\[79\] No DoraHacks BUIDL link appears in the README.\[79\]
- **Deployment:** the live README lists QAgentVault v3 0xd3938c885348759723e5a8fa032c1ce4800c4562 (block 4817433, passkey riders) and v2 0xf2Ba26171f3B98Eb17bc540f7CE6DE508491aB62 (block 4641232).\[79\]
- **Tests:** 58 unit tests with 100% branch coverage of the vault, 6 invariants over 128k random calls, and 28 agent tests.\[79\]
- **Visibility problem:** the README is still labelled "Work in progress".\[79\] Search-engine snapshots still show "QAgentVault | not deployed yet",\[79\] and a judge who skims cached snippets or an old commit could believe QAgent never deployed.

## Comparison: Crowded vs Thin, and Where QAgent Wins

### Track density (based on self-declared tracks in public repos)
| Track | Density | Implication for QAgent |
|---|---|---|
| Native AI Assistants | **Very crowded** (20+ agent-vault entries) | QAgent's home track; "caps + CoP + kill switch" alone won't stand out |
| Confirmation of Payee | **Very crowded** (most agent entries add a name registry) | CoP is now table stakes, not a differentiator |
| Invoice Payments | **Very crowded** (25+, many named "AevumPay") | Avoid positioning as an invoice tool |
| Decentralized Payments | Moderate | **Offline payments fit here**, and only Bridgewise competes |
| Payroll and Vesting | Moderate (about 6–8) | n/a |
| Crowdfunding | Moderate-thin (at least 6, including AevumFund) | n/a |
| Digital Ownership | **Thin** (2, both secondary) | Not QAgent's fit |
| "Another business payment tool": credit lines, offline merchant acceptance | **Nearly empty** | **QAgent's clearest open lane** |

Because prizes are overall (1st/2nd/3rd) rather than per track, a thin track gives no automatic prize. What it buys is a higher score on the 20-point originality criterion.

### Who is strongest and why
1. **Allowance and PayeeGuard** win on criterion 5 (15 points). They use the exact primitives the rubric names, smart accounts, scoped session keys and paymasters, through QDay's own bundler. Allowance adds on-chain ML-DSA-65, which matches QDay's post-quantum brand.
2. **Cleared** wins on evidence and storytelling:
   - the published private key as a dare
   - 8/8 on-chain refusals
   - 417 tests
   - an explicit criteria map
   - verified contracts
   - two videos
   - candid limits

   It is the benchmark for the presentation QAgent needs.
3. **Aevum Clearing House** wins on originality with a hard number (6,120 payments → 7 transactions).
4. **Signatory, SealPay, ImmuneVault** use real post-quantum cryptography, which QDay's judges may reward for brand alignment.
5. **Bridgewise** is QAgent's direct rival on offline. Its real P-256 settlement proof and native Android app are strong. The obfuscated proprietary mesh SDK, missing video and missing BUIDL link are weaknesses.

### Angles nobody else has taken
- **Offline acceptance backed by reserved credit.** Bridgewise does offline payer vouchers. No one else has the merchant protected against overdraw by a line that is **reserved** (neither the agent nor the owner can touch it until expiry), checked locally by the merchant.\[79\] QAgent's EIP-712 vouchers and Bridgewise's P-256 vouchers are similar in mechanics. The difference is the guarantee: QAgent gives the merchant one, Bridgewise gives the payer a session.
- **Agent-managed credit lines.** No lending, BNPL or credit product exists in the field.
- **Lost-phone switch and owner phone alerts as a combined incident-response story.** Others have kill switches, but none frame "my rider lost the phone" as a merchant-ops workflow.
- **Load test.** Apart from Clearing House's throughput numbers and Allowance's 160-invoice bench, no entry shows operational scale.
- **Published red-team results against the live AI.** Only Cleared (2/55 fooled, contract refused both) and Jatah (one injected payment reverted) quantify this.

### Risks for QAgent
- **The feature-overlap trap.** QAgent's spending caps, CoP, owner approvals and AI invoice reading look the same as Paddy, Cleared, Jatah, AegisPay, Clearway and a dozen others. If the demo opens with those features, judges will file QAgent with the crowd.
- **Bridgewise comparison.** Judges who see both will ask what is different. QAgent's answer needs to be on the first screen: browser passkey or fingerprint with no special Android app or proprietary mesh, reserved credit that the merchant can trust, and an AI agent that manages the lines.
- **Platform-integration gap.** From what is public, QAgent doesn't use ERC-4337 session keys, QDay's bundler, a tUSD8 paymaster, x402, ERC-8004 or ML-DSA. Several rivals do, and criterion 5 names these primitives explicitly.

## Recommendations (about 2.5 days left: deadline Dec 11, 08:00 UTC)

1. **Fix the presentation first (highest return, lowest risk):**
   - Remove "Work in progress".
   - Put the v3/v2 vault addresses, explorer links and the exact deployed commit at the top of the README.
   - Add a JUDGING.md that maps each of the seven criteria to evidence, as Cleared and Aevum Clearing House do.
   - Add the DoraHacks BUIDL link to the README.
   - Verify the contracts on the explorer if possible. Cleared shows it can be done.
2. **Make every claim provable on-chain.** Publish a table of transaction hashes for:
   - open credit line
   - offline voucher redeemed
   - overdraw voucher refused
   - CoP mismatch reverted
   - cap exceeded reverted
   - owner approval
   - lost-phone switch revoking the rider key
   - agent invoice payment

   Show the red-team refusals as **reverted transactions on the explorer**, as Jatah does. Judges score "verifiable on-chain activity" under the Demo criterion.\[3\]
3. **Quantify the red team and the load test.** Give a headline number in the style of Cleared's "fooled 2/55, contract refused both" or Clearing House's "6,120 → 7". For example: "N injection attempts against the live model, X fooled the model, 0 paid", and "Y vouchers per minute redeemed under load".
4. **Lead the pitch with the open lane.** Open with: "A delivery rider in a dead zone pays a merchant with a fingerprint. The merchant accepts offline because the money is reserved on-chain." Then show the AI agent managing those lines and paying invoices safely. Present CoP and caps as hygiene, not as the headline. Position the main track as Decentralized Payments / business payment tool, with Native AI Assistants secondary.
5. **Add one QDay-native primitive if feasible in under a day.** In order of effort: (a) route the agent's payments through QDay's ERC-4337 bundler with a scoped session key, as PayeeGuard and SpendShield show is possible; (b) sponsor rider and merchant gas in tUSD8 via a paymaster; (c) at minimum, add a documented "PQ path" section explaining how passkey and agent keys migrate to ML-DSA-65 accounts in QDay's Phase 2.\[18\] If you can't build it, document it honestly. Rivals that state limits plainly read as more credible.
6. **Video and Demo Day readiness.** Record a 2–3 minute video that follows the rubric order. Rehearse a 3–5 minute live run. A team member must be live on **Dec 15 at 06:00 UTC**, and a recording can't replace attendance.\[1\] Keep demo amounts tiny, because faucet tUSD8 is scarce.\[64\]
7. **Submit early, then edit.** DoraHacks lets you edit a BUIDL until the deadline, and review can lag near the close.\[80\]\[81\] Several rivals have shown "Under Review" for days.

## Caveats
- **No gallery data.** I couldn't load the DoraHacks gallery, so **vote and like counts, the official roster and official track tags are missing**. Some listed repos may never have been submitted, and some submissions may lack public repos.
- **Self-reported evidence.** Competitor metrics (test counts, gas, tx hashes, "verified") come from the projects' own READMEs and were not independently checked on the explorer. Treat them as claims.
- **Contradictory platform status.** Where entrants' READMEs disagree with QDay's marketing (ERC-8004, paymaster, x402), I've flagged it rather than resolving it.
- **Moving target.** Repos are changing daily ahead of the deadline, so check the strongest rivals (Cleared, Allowance, PayeeGuard, Bridgewise, Clearing House) again on Dec 10.

## Sources

1. [Aevum Builder Challenge #1: build stablecoin payments on QDay — QDay](https://qday.io/builder-challenge)
2. [Aevum Builder Challenge #1](https://dorahacks.io/hackathon/qday)
3. [Aevum Builder Challenge #1 | Hackathons | MoonHub](https://moonhub.tools/hackathons/aevum-builder-challenge-1-aabed41f03e2)
4. [GitHub - audiya11/agentpocket · GitHub](https://github.com/audiya11/agentpocket)
5. [GitHub - qday-io/aevum-starter-kit: Starter kit for the Aevum Builder Challenge: Foundry contracts, a Next.js app and TypeScript examples for tUSD8 payments on QDay Aevum testnet. · GitHub](https://github.com/qday-io/aevum-starter-kit)
6. [GitHub - Devinricho22/aevumpay-links: Stablecoin payment links for merchants — settled in tUSD8 on QDay Aevum Testnet (chain 44005). Aevum Builder Challenge #1 entry. · GitHub](https://github.com/Devinricho22/aevumpay-links)
7. [GitHub - 0xAceBit/quarries: Quarries - QDay Agent Marketplace: escrow for AI agents on Aevum testnet, funded in tUSD8, paid on proof. · GitHub](https://github.com/0xAceBit/quarries)
8. [GitHub - skydrop1711-collab/aevum-pay · GitHub](https://github.com/skydrop1711-collab/aevum-pay)
9. [GitHub - BhariGowda/Summitpay-QDay: Goal-based crowdfunding with gasless tUSD8 pledges on QDay Aevum testnet. Aevum Builder Challenge #1 · GitHub](https://github.com/BhariGowda/Summitpay-QDay)
10. [GitHub - KaushalGoud/SealPay · GitHub](https://github.com/KaushalGoud/SealPay)
11. [GitHub - danisefa/aevum-payables-agent: Aevum Payables Agent: stablecoin invoice payments for humans and AI agents on QDay Aevum testnet (Aevum Builder Challenge #1) · GitHub](https://github.com/danisefa/aevum-payables-agent)
12. [GitHub - Rio-M666/aevum-invoice-checkout: InvoiceCheckout — exact-amount invoice payments in tUSD8 on Aevum testnet. Aevum Builder Challenge #1 entry (Invoice Payments track). · GitHub](https://github.com/Rio-M666/aevum-invoice-checkout)
13. [GitHub - buahrasa01-hub/aevum-invoices: Aevum Invoices — send an invoice, get paid in tUSD8 on Aevum testnet. Aevum Builder Challenge #1. Based on Aevum Starter Kit (MIT, PQA Labs). · GitHub](https://github.com/buahrasa01-hub/aevum-invoices)
14. [DoraHacks Hackathon Newsletter, November, 2026 III](https://dorahacks.io/blog/events/dora-hackathons)
15. [My AI agents paid each other 6,120 times. Only 7 transactions hit the chain. — wpnews](https://wpnews.pro/news/my-ai-agents-paid-each-other-6120-times-only-7-transactions-hit-the-chain)
16. [GitHub - andiPangeranm142/agentpay: AgentPay — autonomous stablecoin bill payments on Aevum testnet (Aevum Builder Challenge #1, Native AI Assistants) · GitHub](https://github.com/andiPangeranm142/agentpay)
17. [GitHub - skymiller1509-blip/per-second-stream · GitHub](https://github.com/skymiller1509-blip/per-second-stream)
18. [GitHub - KLe518314/payrail-aevum · GitHub](https://github.com/KLe518314/payrail-aevum)
19. [GitHub - Stylenexy/cleared: Our AI pays our contractors. Here is its private key. Accounts payable for DAOs on Aevum testnet: the contract pays only approved bills, on their due date. · GitHub](https://github.com/Stylenexy/cleared)
20. [GitHub - ngominhtam1998/aevum-stream: AevumStream: Per-Second tUSD8 Payroll & Vesting Vault with ERC-8004 Confirmation of Payee on QDay Aevum (Chain 44005) · GitHub](https://github.com/ngominhtam1998/aevum-stream)
21. [GitHub - noegng/Allowance: Agent payeur de factures sous contrôle — Aevum Builder Challenge #1 · GitHub](https://github.com/noegng/Allowance)
22. [GitHub - emilhuseyn/aevum-qday: PayeeGuard: confirmation of payee for stablecoin invoices on Aevum, with AI agents paying through scoped ERC-4337 session keys · GitHub](https://github.com/emilhuseyn/aevum-qday)
23. [GitHub - Nifemi0/aevumpay: AevumPay — stablecoin payment app on QDay Aevum testnet (tUSD8): username payments + storefront + gasless · GitHub](https://github.com/Nifemi0/aevumpay)
24. [GitHub - naomi448/payreceipt · GitHub](https://github.com/naomi448/payreceipt)
25. [GitHub - Lorapay-Bridgewise/bridgewise-aevum-pay](https://github.com/Lorapay-Bridgewise/bridgewise-aevum-pay)
26. [GitHub - codeswithroh/aevum-clearing-house: Multilateral netting for AI-agent payments on QDay Aevum: thousands of x402 payments, one settlement, only the nets move. · GitHub](https://github.com/codeswithroh/aevum-clearing-house)
27. [GitHub - a252937166/signatory: A tUSD8 business payment account on QDay Aevum whose spending key is ML-DSA-65, verified on-chain. Entry for the Aevum Builder Challenge #1. · GitHub](https://github.com/a252937166/signatory)
28. [GitHub - doomsday0965/paddy: Paddy - AI payments clerk with on-chain spending limits on Aevum testnet · GitHub](https://github.com/doomsday0965/paddy)
29. [GitHub - muhamadrizki025/jatah: Allowances for AI agents: on-chain spending mandates + x402 pay-per-request in tUSD8 on QDay Aevum testnet (Aevum Builder Challenge #1) · GitHub](https://github.com/muhamadrizki025/jatah)
30. [GitHub - LeDenti/antitout-aevum: ImmuneVault: an immune system for AI agents that pay in stablecoin on QDay Aevum (ML-DSA-65 seals, caps, quarantine, escrow, verifiable journal). Aevum Builder Challenge #1. · GitHub](https://github.com/LeDenti/antitout-aevum)
31. [GitHub - aishwaryanevrekar/aegispay: AegisPay: policy-guarded agentic tUSD8 payments on QDay Aevum (44005) — ERC-8004 identity, scoped session keys, human approval, instant kill switch. MIT, original. · GitHub](https://github.com/aishwaryanevrekar/aegispay)
32. [GitHub - muradcift/aevum-guard: AevumGuard: Programmable tUSD8 treasury & AI agent spend policy firewall on QDay Aevum Testnet · GitHub](https://github.com/muradcift/aevum-guard)
33. [GitHub - cecon123/clearway: Programmable tUSD8 agent & team treasury with scoped session keys, rolling caps, Confirmation of Payee, EIP-3009 gasless deposits, and instant kill switch on QDay Aevum (44005). · GitHub](https://github.com/cecon123/clearway)
34. [GitHub - macjayz/spendshield: Give your AI agents a budget, not your wallet. Scoped, revocable tUSD8 spending for agents on QDay Aevum testnet. · GitHub](https://github.com/macjayz/spendshield)
35. [GitHub - sjgant80-hub/kar-paid-on-proof: Settlement that waits for proof: an ERC-8004 agent pays tUSD8 on QDay Aevum testnet only for DocDec-verified work, through a session key it cannot exceed. Aevum Builder Challenge #1. · GitHub](https://github.com/sjgant80-hub/kar-paid-on-proof)
36. [GitHub - masboyalexandria/aevum-agentpay: AgentPay — session-key vault for AI agents (Aevum Builder Challenge #1, DoraHacks) · GitHub](https://github.com/masboyalexandria/aevum-agentpay)
37. [GitHub - ViniRChaves/aevum-agent-payments: Programmable payments for AI agents on Aevum Testnet (QDay): EIP-712 payment mandates, scope-restricted session keys, hard tUSD8 caps on-chain, and an anti-prompt-injection guard that simulates every transaction before signing. · GitHub](https://github.com/ViniRChaves/aevum-agent-payments)
38. [GitHub - oboobotenefiok/aevumaegis: Guardian Of The Aevumzy : An on-chain behavioral circuit breaker that freezes a compromised AI agent's session key before it can drain a stablecoin wallet, with tamper-evident forensics and a governed re-arm path. · GitHub](https://github.com/oboobotenefiok/aevumaegis)
39. [GitHub - edycutjong/brake: 🛑 Pre-signed stop-payments for stablecoin payment runs on QDay Aevum. An AI agent can cancel a tUSD8 payment before payday — it can't make one. · GitHub](https://github.com/edycutjong/brake)
40. [GitHub - bunsel01/aevum-scoped-pay: ScopedPay — scoped payment sessions and exact-amount invoices for AI agents on Aevum (DoraHacks Aevum Builder Challenge) · GitHub](https://github.com/bunsel01/aevum-scoped-pay)
41. [GitHub - yektzy/aevumpay: AevumPay — invoices and payment links with tUSD8 on Aevum testnet (Aevum Builder Challenge #1 — QDay) · GitHub](https://github.com/yektzy/aevumpay)
42. [dragonavatar.base.eth (@Uyekt23) on X](https://x.com/Uyekt23)
43. [GitHub - Goatleaf12/aevum-paylink: Aevum PayLink — invoice + escrow pay-links in tUSD8, payable by humans or AI agents. Aevum Builder Challenge #1 (DoraHacks). · GitHub](https://github.com/Goatleaf12/aevum-paylink)
44. [GitHub - satriayusuf/paylink-aevum: PayLink — stablecoin payment links with escrow and buyer protection on Aevum testnet (tUSD8). Built for the Aevum Builder Challenge #1 (QDay) on DoraHacks. · GitHub](https://github.com/satriayusuf/paylink-aevum)
45. [GitHub - ZQ051031/aevum-builder-challenge: Aevum Pay — tUSD8 merchant checkout / invoice flow (Aevum Builder Challenge #1) · GitHub](https://github.com/ZQ051031/aevum-builder-challenge)
46. [GitHub - Ibnu3456787/aevum-pay: Aevum Pay — stablecoin payment links and AI agent payments on Aevum testnet (QDay hackathon) · GitHub](https://github.com/Ibnu3456787/aevum-pay)
47. [GitHub - Tiannuryadins/aevum-pay: AevumPay — tUSD8 invoice escrow for stablecoin payments on Aevum testnet (Aevum Builder Challenge #1 entry). · GitHub](https://github.com/Tiannuryadins/aevum-pay)
48. [GitHub - devbox-zero-ops/aevumpay: Trustless tUSD8 Invoice Payments & Confirmation-of-Payee Escrow on QDay Aevum Testnet (Chain ID 44005). Built for Aevum Builder Challenge #1. · GitHub](https://github.com/devbox-zero-ops/aevumpay)
49. [GitHub - minorCoder/aevum-pay: Gasless EIP-3009 tUSD8 Invoice, Confirmation-of-Payee & Milestone Escrow dApp for QDay Aevum Testnet (Chain ID 44005) · GitHub](https://github.com/minorCoder/aevum-pay)
50. [GitHub - matrixneoaiagent/aevum-pay-agent: Aevum Pay Agent — tUSD8 invoice and settlement app for the QDay Aevum testnet (Aevum Builder Challenge #1). Verified contract + web UI + zero-dependency agent CLI with a spend cap. · GitHub](https://github.com/matrixneoaiagent/aevum-pay-agent)
51. [GitHub - sirfitoo10/aevum-agentpay-invoice: AgentPay Invoice — AI-agent invoice payments on Aevum Testnet (tUSD8) — Aevum Builder Challenge #1. EIP-712 signed invoices, guarded agent vault, payee name registry. · GitHub](https://github.com/sirfitoo10/aevum-agentpay-invoice)
52. [GitHub - Waguri-7/Waguri-7 · GitHub](https://github.com/Waguri-7/Waguri-7)
53. [GitHub - luxedigitalnest/ldn-aevum-invoice-guard: Original testnet stablecoin invoice proof on QDay Aevum · GitHub](https://github.com/luxedigitalnest/ldn-aevum-invoice-guard)
54. [GitHub - jayblast-spec/clearname: Clearname: tUSD8 invoices on QDay Aevum testnet that settle only after the payer types the payee name and address tail. MIT. · GitHub](https://github.com/jayblast-spec/clearname)
55. [Clearbill Demo](https://yrndeen.github.io/clearbill/)
56. [GitHub - agusher21/aevum-payee-check: Payee Check — Confirmation of Payee for tUSD8 stablecoin payments on the QDay Aevum testnet. Aevum Builder Challenge #1 (DoraHacks). · GitHub](https://github.com/agusher21/aevum-payee-check)
57. [GitHub - charry99/aevum-payshield: PayShield on Aevum — Confirmation of Payee for tUSD8 stablecoin payments (Aevum Builder Challenge #1) · GitHub](https://github.com/charry99/aevum-payshield)
58. [GitHub - Seintian/qday-aevum: Idiomatic Rust stablecoin payment and agentic guardrail workspace for QDay Aevum Builder Challenge #1 (Chain ID 44005, tUSD8) · GitHub](https://github.com/Seintian/qday-aevum)
59. [GitHub - dr4ken-soul/Signet · GitHub](https://github.com/dr4ken-soul/Signet)
60. [GitHub - draarivpatel-ui/pq-payguard: Quantum risk-gated tUSD8 escrow on QDay Aevum testnet: the exposure score picks the on-chain release path (chain 44005) · GitHub](https://github.com/draarivpatel-ui/pq-payguard)
61. [GitHub - Chichuzxy/aevum-pay: Metered agent payments with on-chain receipts — Aevum Builder Challenge #1 (QDay 44005) · GitHub](https://github.com/Chichuzxy/aevum-pay)
62. [GitHub - scottof/undo-pay: Refundable stablecoin checkout with instant merchant payout, on QDay Aevum testnet (Aevum Builder Challenge #1) · GitHub](https://github.com/scottof/undo-pay)
63. [GitHub - breezesamuel/autotasker-hub-aevum: AutoTasker Hub — Machine-Payable Public Data Infrastructure for QDay Aevum Testnet · GitHub](https://github.com/breezesamuel/autotasker-hub-aevum)
64. [GitHub - CodeBlocker52/AutoRail · GitHub](https://github.com/CodeBlocker52/AutoRail)
65. [Anand](https://dorahacks.io/builder/anand0x)
66. [GitHub - AndreyJackKali/aevum-escrow: Gasless programmable tUSD8 milestone escrow & AI-agent settlement hub on QDay Aevum Testnet (Chain 44005, Shanghai EVM) · GitHub](https://github.com/AndreyJackKali/aevum-escrow)
67. [GitHub - sawi57003-ops/aevum-stablepay: StablePay — escrowed tUSD8 payments on QDay Aevum testnet. Aevum Builder Challenge #1 (DoraHacks). · GitHub](https://github.com/sawi57003-ops/aevum-stablepay)
68. [GitHub - honyg143/Relaypay · GitHub](https://github.com/honyg143/Relaypay)
69. [GitHub - koomboecha/streampay: StreamPay — salary streaming in tUSD8 for the Aevum Builder Challenge #1: employer funds once, pay vests per second, withdraw anytime. · GitHub](https://github.com/koomboecha/streampay)
70. [GitHub - kaksv/QDay-Stream-Opencode: Stream stablecoins on QDAY Aeveum by the second. · GitHub](https://github.com/kaksv/QDay-Stream-Opencode)
71. [GitHub - GimaCapital/qday-streaming-agent: QDay Aevum Builder Challenge Streaming Payment Agent · GitHub](https://github.com/GimaCapital/qday-streaming-agent)
72. [GitHub - teethaking/PayStream · GitHub](https://github.com/teethaking/PayStream)
73. [Builds - Fund Open Source Innovation](https://dorahacks.io/build)
74. [GitHub - 0xNexuz/eranos · GitHub](https://github.com/0xNexuz/eranos)
75. [GitHub - nikhil-pn/biuwui: Biu Wui 標會: a gasless bid-for-the-pot savings circle in tUSD8 on QDay Aevum (Aevum Builder Challenge #1) · GitHub](https://github.com/nikhil-pn/biuwui)
76. [GitHub - Xyrelix/Xyrelix: Read about me · GitHub](https://github.com/Xyrelix/Xyrelix)
77. [GitHub - M0izz/Stableon: Stableon ProofCrowd Anti-Rug Milestone Crowdfunding, Autonomous ERC-8004 Contributor Payroll, Post-Quantum Hash-Chain Release Gates & Liquid Revenue-Share Ownership on QDay Aevum (tUSD8) Based on Aevum Starter Kit (MIT, PQA Labs). · GitHub](https://github.com/M0izz/Stableon)
78. [GitHub - Edcode-bot/keyturn: A stablecoin checkout for digital goods, for people and AI agents. Payment completes only when delivery is proven. · GitHub](https://github.com/Edcode-bot/keyturn)
79. [GitHub - sollid-web/QAgent · GitHub](https://github.com/sollid-web/QAgent)
80. [The Turing Test Hackathon 2026](https://dorahacks.io/hackathon/mantleturingtesthackathon2026/qa)
81. [NYC HAQ](https://dorahacks.io/hackathon/nyc-haq/submission-guide)
