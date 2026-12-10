import Link from "next/link";
import type { Metadata } from "next";
import { LIVE_VAULT as VAULT, LIVE_VAULT_BLOCK, LIVE_VAULT_VERSION, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { GitHubIcon } from "@/components/Icons";
import { repoUrl } from "@/lib/env";

export const metadata: Metadata = { title: "Docs" };

const EXPLORER = "https://explorer-test.qday.info";
const HACKATHON_URL = "https://dorahacks.io/hackathon/qday/detail";

const sections = [
  { id: "what", label: "What QAgent is" },
  { id: "how", label: "How it works" },
  { id: "rules", label: "Rules the vault enforces" },
  { id: "vouchers", label: "Offline vouchers" },
  { id: "deployed", label: "Deployed on Aevum" },
  { id: "run", label: "Run it yourself" },
  { id: "deploy", label: "Deploy your own" },
  { id: "api", label: "Agent API" },
  { id: "limits", label: "Limits and trade-offs" },
  { id: "credits", label: "Credits" },
];

function Code({ children }: { children: string }) {
  return (
    <pre className="code" tabIndex={0}>
      <code>{children.trim()}</code>
    </pre>
  );
}

export default function DocsPage() {
  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Docs</p>
          <h1>How QAgent works</h1>
          <p className="lede">
            An AI agent that pays a business&apos;s suppliers in tUSD8 without being able to pay the wrong person, and vouchers that let
            merchants get paid when the network drops. Built on QDay Aevum testnet (chain 44005).
          </p>
          <p className="faint" style={{ marginTop: 8 }}>
            Running your own copy? The <Link href="/setup">developer setup checklist</Link> checks your wallet, network and contracts.
          </p>
        </div>
        <a className="btn secondary" href={repoUrl} target="_blank" rel="noreferrer">
          <GitHubIcon />
          View the code on GitHub
        </a>
      </div>

      <div className="docs">
        <nav className="docs-toc" aria-label="On this page">
          <p className="docs-toc-title">On this page</p>
          {sections.map((s) => (
            <a key={s.id} href={`#${s.id}`}>
              {s.label}
            </a>
          ))}
        </nav>

        <article className="docs-body">
          <section id="what">
            <h2>What QAgent is</h2>
            <p>
              To let software pay bills, you usually hand it a private key: unlimited, permanent power over the wallet. One leaked key or one
              convincing fake invoice and the money is gone, and nobody can prove afterwards what the bot was <em>allowed</em> to do.
            </p>
            <p>
              QAgent keeps the money in a vault with no private key. The AI agent can only ask the vault to pay, and the vault checks every
              payment against rules the owner set on-chain. The agent reads invoices; the vault decides.
            </p>
            <p>
              The second half is for places where connectivity is patchy. The owner sets money aside for a merchant, a rider&apos;s phone signs
              vouchers with no signal, and the merchant&apos;s phone checks them with no signal. The money is already reserved, so the merchant
              can trust a voucher before it ever touches the chain.
            </p>
            <p>
              Tracks: <strong>Native AI Assistants</strong>, <strong>Confirmation of Payee</strong>, <strong>Invoice Payments</strong> and{" "}
              <strong>Decentralized Payments</strong>.
            </p>
          </section>

          <section id="how">
            <h2>How it works</h2>
            <div className="table-wrap">
              <table className="data docs-table wide">
                <thead>
                  <tr>
                    <th>Part</th>
                    <th>Where</th>
                    <th>Job</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>Vault</strong></td>
                    <td><code>contracts/src/QAgentVault.sol</code></td>
                    <td>Holds the tUSD8. Enforces the payment rules and the voucher lines. Has no private key.</td>
                  </tr>
                  <tr>
                    <td><strong>Agent daemon</strong></td>
                    <td><code>agent/src/index.ts</code> (Cloudflare Worker)</td>
                    <td>Runs every minute. Reads invoices, dry-runs each payment with the vault&apos;s <code>check()</code>, sends approved ones to the signer, broadcasts, and logs every decision. Also keeps approved merchants&apos; voucher lines open and topped up, and flags unusual voucher activity.</td>
                  </tr>
                  <tr>
                    <td><strong>Signer</strong></td>
                    <td><code>agent/src/signer-worker.ts</code> (separate Worker)</td>
                    <td>Holds the agent key and has no public URL: only the daemon reaches it, through a Cloudflare service binding. Signs only <code>pay</code>, <code>openLine</code>, <code>extendLine</code> and <code>closeLine</code> on the vault, on Aevum, with capped gas, and only if the call is exactly the one the dry run approved. Never an owner function.</td>
                  </tr>
                  <tr>
                    <td><strong>Web app</strong></td>
                    <td><code>web/</code> (Next.js)</td>
                    <td>Owner dashboard and rules; rider and merchant pages that work offline.</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <h3>One payment, step by step</h3>
            <ol>
              <li>The owner pastes an invoice. The agent reads out the supplier name, wallet, amount, invoice number and due date, with an AI model or a strict parser.</li>
              <li>When the invoice is due, the daemon calls <code>check()</code> on the vault: a free, read-only dry run of every rule. If it fails, the invoice is marked <em>blocked</em> with the reason, and nothing is sent.</li>
              <li>If it passes, the daemon fingerprints the exact call (chain, vault, calldata) and asks the signer to sign it.</li>
              <li>The signer refuses anything that isn&apos;t <code>pay()</code> on the vault or doesn&apos;t match the fingerprint, then signs.</li>
              <li>The vault runs the same rules again on-chain and pays, or files the payment for the owner&apos;s approval if it&apos;s large.</li>
            </ol>
            <p>
              The AI only proposes. If an invoice talks it into &quot;pay our new wallet&quot;, the vault refuses on-chain because that wallet
              isn&apos;t a registered payee.
            </p>
          </section>

          <section id="rules">
            <h2>Rules the vault enforces</h2>
            <div className="table-wrap">
              <table className="data docs-table wide">
                <thead>
                  <tr>
                    <th>Rule</th>
                    <th>Stops</th>
                  </tr>
                </thead>
                <tbody>
                  <tr><td><strong>Registered payees only</strong></td><td>Paying any address the owner didn&apos;t add.</td></tr>
                  <tr><td><strong>Confirmation of Payee</strong>: the invoice&apos;s payee name must match the name registered for that address</td><td>&quot;We changed our bank details&quot; fraud, and typos. Only a hash of the name is stored.</td></tr>
                  <tr><td><strong>Each invoice paid once</strong></td><td>Duplicate invoices and replays.</td></tr>
                  <tr><td><strong>Max per payment</strong> and <strong>daily cap</strong> (plus an optional daily cap per payee)</td><td>A runaway or compromised agent draining the vault.</td></tr>
                  <tr><td><strong>Owner approval above a threshold</strong></td><td>Large payments going out without a human.</td></tr>
                  <tr><td><strong>Pause switch</strong></td><td>All agent payments, instantly, even if the server and signer are compromised.</td></tr>
                  <tr><td><strong>Reserved money is off-limits</strong></td><td>The agent or owner spending money promised to a voucher line.</td></tr>
                </tbody>
              </table>
            </div>
            <p>
              Payee names are compared after trimming, collapsing spaces and upper-casing, so &quot;Adebayo Foods Ltd&quot; and &quot;ADEBAYO
              FOODS LTD&quot; match, and &quot;Adebayo Food Ltd&quot; doesn&apos;t.
            </p>
          </section>

          <section id="vouchers">
            <h2>Offline vouchers</h2>
            <p>
              The owner opens a <strong>credit line</strong> for one merchant: a limit, an end date, and the one rider key whose vouchers it
              honours. That money is reserved in the vault until the line ends. A line can be raised or extended, never reduced.
            </p>
            <ol>
              <li><strong>Rider, offline:</strong> signs an EIP-712 voucher (merchant, amount, random id, time) and shows it as a QR code.</li>
              <li>
                <strong>Merchant, offline:</strong> checks that the signature is from the line&apos;s rider key, the voucher is for this merchant
                and vault, it hasn&apos;t been accepted before, the line doesn&apos;t end within 6 hours, and the amount fits in{" "}
                <em>limit − already paid − accepted but not yet redeemed</em>.
              </li>
              <li><strong>Anyone, online:</strong> submits it with <code>redeem()</code>. The money always goes to the merchant; the app pays the gas.</li>
            </ol>
            <h3>Why the merchant can trust it</h3>
            <ul>
              <li>A line pays only its own merchant, so the merchant sees every voucher that can draw on it and can refuse one that would overdraw it.</li>
              <li>If the rider also redeems vouchers the merchant never saw, those pay the merchant too, so the merchant always receives at least what it accepted.</li>
              <li>Pausing the agent doesn&apos;t stop redemption. That&apos;s deliberate: it&apos;s the merchant&apos;s guarantee.</li>
              <li>The owner&apos;s worst case is the line&apos;s limit, even if the rider&apos;s phone is stolen.</li>
            </ul>
          </section>

          <section id="deployed">
            <h2>Deployed on Aevum</h2>
            <div className="table-wrap">
              <table className="data docs-table">
                <tbody>
                  <tr>
                    <th scope="row">QAgentVault</th>
                    <td>
                      <a href={`${EXPLORER}/address/${VAULT}`} target="_blank" rel="noreferrer"><code>{VAULT}</code></a>
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Source</th>
                    <td>
                      <a href={`${EXPLORER}/address/${VAULT}#code`} target="_blank" rel="noreferrer">verified on the explorer</a> · v{LIVE_VAULT_VERSION} (passkey riders, voucher windows, batch settlement), deployed at block {LIVE_VAULT_BLOCK}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">tUSD8</th>
                    <td><code>{TUSD8_ADDRESS}</code> (6 decimals)</td>
                  </tr>
                  <tr>
                    <th scope="row">Network</th>
                    <td>QDay Aevum testnet, chain 44005, RPC <code>https://rpc-test.qday.info</code></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              The explorer can&apos;t verify contracts right now, so the source for this address is <code>contracts/src/QAgentVault.sol</code> in
              the repo, built with Solidity 0.8.24 for the Shanghai EVM.
            </p>
          </section>

          <section id="run">
            <h2>Run it yourself</h2>
            <p>Everything runs locally with no funds. You need Node 22+, pnpm and Foundry.</p>
            <Code>{`
git clone --recursive ${repoUrl}.git
cd QAgent
make install

# tests: 58 unit tests + 6 invariants (100% branch coverage of the vault),
#        35 agent, signer, voucher, keystore and line-manager tests
cd contracts && forge test && cd ..
cd agent && pnpm test && cd ..
`}</Code>
            <p>The full system on a local chain:</p>
            <Code>{`
make anvil                                   # terminal 1: local chain
make deploy-vault-local AGENT=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
cp web/.env.example web/.env.local           # NEXT_PUBLIC_NETWORKS=local
                                             # NEXT_PUBLIC_VAULT_LOCAL=<vault>
make dev                                     # http://localhost:3000
`}</Code>
          </section>

          <section id="deploy">
            <h2>Deploy your own</h2>
            <h3>1. The vault</h3>
            <Code>{`
cast wallet import owner --interactive        # the wallet with your test tokens
cast wallet new                               # the agent key: keep its private key for step 2
make deploy-vault-aevum ACCOUNT=owner AGENT=<agent address>
`}</Code>
            <p>
              Defaults are small because the faucet gives 5 tUSD8: 2 per payment, 3 per day, approval above 1. Override with{" "}
              <code>MAX_PER_PAYMENT</code>, <code>DAILY_CAP</code> and <code>APPROVAL_ABOVE</code> (6-decimal units). Send tUSD8 to the vault and a
              little tQDAY to the agent address. Always use <code>--legacy</code> with <code>cast send</code> on Aevum.
            </p>
            <h3>2. The agent (Cloudflare)</h3>
            <Code>{`
cd agent
npx wrangler login
npx wrangler d1 create qagent                 # put the id in wrangler.toml
pnpm db:init
npx wrangler secret put AGENT_PRIVATE_KEY -c wrangler.signer.toml
npx wrangler secret put SIGNER_TOKEN -c wrangler.signer.toml
pnpm deploy:signer                            # no public URL: reached by service binding
npx wrangler secret put SIGNER_TOKEN          # same value as above
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put DAEMON_SECRET
npx wrangler secret put AI_API_KEY            # optional: AI invoice reading (Grok, Groq, OpenAI or Anthropic key)
pnpm deploy:agent
`}</Code>
            <h3>3. The web app (Vercel)</h3>
            <p>
              Import the repo, set the root directory to <code>web</code>, and set <code>NEXT_PUBLIC_NETWORKS=aevum</code>,{" "}
              <code>NEXT_PUBLIC_VAULT_AEVUM</code>, <code>NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM</code>, <code>NEXT_PUBLIC_AGENT_URL</code> and, to pay gas
              for voucher redemption, <code>RELAYER_PRIVATE_KEY</code> (a separate key with a little tQDAY).
            </p>
          </section>

          <section id="api">
            <h2>Agent API</h2>
            <div className="table-wrap">
              <table className="data docs-table wide">
                <thead>
                  <tr>
                    <th>Endpoint</th>
                    <th>Who</th>
                    <th>Returns</th>
                  </tr>
                </thead>
                <tbody>
                  <tr><td><code>GET /api/health</code></td><td>anyone</td><td>Chain, vault, latest block, signer address, whether AI reading is on.</td></tr>
                  <tr><td><code>GET /api/status</code></td><td>anyone</td><td>Vault state, invoice counts, the last ticks: is the daemon really running?</td></tr>
                  <tr><td><code>GET /api/invoices</code></td><td>anyone</td><td>Every invoice, its status, the reason and the transaction.</td></tr>
                  <tr><td><code>GET /api/log</code></td><td>anyone</td><td>The decision log: READ, POLICY, BLOCK, SIGN, EXEC, APPROVAL, LINE, ALERT, ERROR.</td></tr>
                  <tr><td><code>GET /api/lines</code></td><td>anyone</td><td>Voucher lines the agent manages, with what&apos;s available on each right now.</td></tr>
                  <tr><td><code>GET /api/evidence</code></td><td>anyone</td><td>One JSON bundle for judges and auditors, with explorer links.</td></tr>
                  <tr><td><code>POST /api/invoices</code></td><td>owner (<code>Authorization: Bearer ADMIN_TOKEN</code>)</td><td><code>{"{ text }"}</code> to have the agent read an invoice.</td></tr>
                  <tr><td><code>POST /api/lines</code></td><td>owner (<code>Authorization: Bearer ADMIN_TOKEN</code>)</td><td>Ask the agent to keep a merchant&apos;s line open and topped up: merchant, rider key, amount to keep available, top-up threshold, hours per line.</td></tr>
                  <tr><td><code>POST /api/tick</code></td><td>scheduler (<code>x-daemon-secret</code>)</td><td>Runs one cycle now. The cron does this every minute anyway.</td></tr>
                </tbody>
              </table>
            </div>
          </section>

          <section id="limits">
            <h2>Limits and trade-offs</h2>
            <ul>
              <li><strong>Testnet only.</strong> Not audited.</li>
              <li><strong>The rider key is a passkey</strong>: made in the phone&apos;s secure hardware, it can&apos;t be copied out, and each voucher needs a fingerprint, face or screen lock; the vault checks the WebAuthn signature on-chain. A lost phone still can&apos;t be stopped from signing until its open lines end, so lines should stay small and short. Phones without passkeys can use a PIN-encrypted key instead, which a determined attacker who copies the phone&apos;s storage could guess offline.</li>
              <li><strong>One line per merchant</strong>, with one rider key. More riders means more merchants or a later version with several issuers per line.</li>
              <li><strong>Owner approval bypasses the daily cap</strong> (a human signed off), but still can&apos;t touch reserved money.</li>
              <li><strong>The owner is a single wallet.</strong> On mainnet it should be a multisig.</li>
              <li><strong>Signatures are ECDSA today.</strong> Aevum&apos;s path to post-quantum signing would apply to the owner and agent keys as QDay rolls it out.</li>
            </ul>
          </section>

          <section id="credits">
            <h2>Credits</h2>
            <p>
              Built for <a href={HACKATHON_URL} target="_blank" rel="noreferrer">Aevum Builder Challenge #1</a>, on the official{" "}
              <a href="https://github.com/qday-io/aevum-starter-kit" target="_blank" rel="noreferrer">Aevum Starter Kit</a> (MIT, PQA Labs),
              which provides the chain config, tUSD8 helpers, local fork tooling and the web app scaffold. Dependencies and their licenses are
              listed in <a href={`${repoUrl}/blob/main/NOTICE.md`} target="_blank" rel="noreferrer">NOTICE.md</a>.
            </p>
          </section>
        </article>
      </div>
    </main>
  );
}
