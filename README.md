# Alfrd Solana Kit

**Build the future of stablecoins.** A TypeScript starter for Alfrd's Payments & Money Movement track. Choose payouts, programmable invoices or agentic payments with pay.sh/x402. The kit handles the safe payment boundary; your team decides what to build and why it matters.

## Start here

This kit sends test USDC through the **Solana Developer Platform (SDP)**, a service that holds your wallet, signs payments and tracks them. You need your own free devnet account, a wallet, an API key and a little test USDC. It takes about ten minutes, and nothing here involves real money. If possible, do it before the event.

You need Node.js 22.18+ (Node 22 LTS recommended) and an email address.

### 1. Install

```sh
npm ci
npm test
cp .env.example .env
```

`cp` works in Git Bash, PowerShell, macOS and Linux (in Windows `cmd`, use `copy`). Run it once: it replaces any existing `.env`. The new file is ignored by Git and holds your secrets. Leave it empty for now.

### 2. Create your SDP workspace

1. Open the [devnet dashboard](https://platform-devnet.solana.com) and click **Create account**. Use an email address and a password.
2. Name your organisation when asked. You get a **Default Sandbox Project** on devnet. Use that one. One person per team does this, and the team shares the result privately.

### 3. Create a wallet

1. Open **Wallets** and click **Create wallet**.
2. Choose **Privy**, then **SDP's Privy account**. This option needs no setup of your own.
3. Give it a label such as `team-wallet` and click **Create wallet**. Copy the address shown.

This wallet needs **no SOL**: SDP pays the network fee on every transfer it signs for a Privy wallet. It only needs test USDC.

### 4. Fund the wallet with test USDC

At the [Circle faucet](https://faucet.circle.com/), choose **USDC** on **Solana Devnet**, paste the wallet address and request tokens. The faucet limits how much each address can get in a period, so ask for a few USDC and spend carefully. Ask the organisers if it refuses you.

### 5. Create an API key

Do this after step 3, because the key has to name your wallet.

1. Open **API keys** and click **Create new API key**.
2. Give it a name. Leave **Allowed IP addresses** empty, and set **Expiration** only if you want one.
3. Tick these permissions:

| Permission         | Tick                   | Needed for               |
| ------------------ | ---------------------- | ------------------------ |
| Wallets            | Read                   | Wallet list and balances |
| Transfers          | Execute                | First payment            |
| Transfer batches   | Execute                | Payouts                  |
| Counterparties     | **Manage and Execute** | Registering recipients   |
| Payment requests   | Manage                 | Invoices                 |
| Recurring payments | **Manage and Execute** | Subscriptions (outgoing) |

4. Under **Access**, choose **Selected wallets** and select your wallet.
5. Click **Create key** and copy the key straight away. It starts with `sf_` and is shown **only once**. If you lose it, delete it and create another.

### 6. Fill in `.env`

Open `.env` and set the three values:

```sh
SDP_API_KEY=sf_paste_the_whole_key_here
SDP_PROJECT_ID=your_project_id
SDP_WALLET_ID=cwlt_your_wallet_id
```

| Variable         | Where to find it                                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `SDP_API_KEY`    | The key from step 5                                                                                                    |
| `SDP_PROJECT_ID` | The part of the dashboard address after `/dashboard/`, for example `platform-devnet.solana.com/dashboard/PROJECT_ID/…` |
| `SDP_WALLET_ID`  | The `custodyId` (not `providerId`) of your wallet. Run the command below, then copy it from the output                 |

Never commit `.env` or paste your key into an AI assistant. Selecting text in an editor can share it with some assistants.

### 7. Check it works

```sh
npm run setup -- check
```

This lists your wallets and test USDC balances, then tells you what to do next:

```text
{ "custodyId": "cwlt_…", "providerId": "privy_…", "address": "…", "canExecute": true, "usdc": "5.000000" }
Next: Ready. Preview a payment: npm run quickstart -- demo-001 RECIPIENT_ADDRESS 0.10
```

It is ready when the last line starts with `Next: Ready`. Until then it names the next thing to fix, such as setting `SDP_WALLET_ID` or funding the wallet.

For a recipient you can create a second wallet in the dashboard (step 3 again) and use its address. It needs no funds and no extra app.

### If something fails

| Message                        | What to do                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------- |
| `401`                          | Check that the whole key is in `.env` and that it was created on the devnet dashboard |
| `403 INSUFFICIENT_PERMISSIONS` | Edit the key and tick the permission named below the error                            |
| `403` about wallet access      | Edit the key and select the wallet under **Access**                                   |
| `400 TRANSACTION_FAILED`       | Check the balance and the dashboard record before sending under a new reference       |
| `429`                          | Wait, then retry with the same reference                                              |
| Anything else                  | Check the dashboard, then ask the organisers                                          |

The optional `setup wallet` command creates another wallet through the API. It needs Wallets **Manage**, and you must then add the new wallet to your key under **Access**. `setup recipient` registers a beneficiary. Both need `--execute`; use the same operation reference on repeat attempts.

## Make your first payment

Substitute the address of a second devnet wallet that should receive the payment for `ADDRESS`. Review the output before adding `--execute`:

```sh
npm run quickstart -- demo-001 ADDRESS 0.10
npm run quickstart -- demo-001 ADDRESS 0.10 --execute
```

Copy the returned transaction signature into `npm run inspect -- SIGNATURE` or open its Explorer link. Add the recipient and amount (`npm run inspect -- SIGNATURE ADDRESS 0.10`) to check the credit too. A missing finalised RPC result is not evidence that a payment failed. Do not send a replacement payment when the result is uncertain.

## Pick a direction

The three headline directions use two separate rails. Payouts and invoices use the SDP devnet wallet configured above. Agentic payments use pay.sh's ephemeral Surfpool sandbox wallet; they do not use the SDP key or balance.

**Payouts:** register each recipient (`npm run setup -- recipient contact-001 ADDRESS --execute`). Copy the returned IDs and address into a local JSON file using the shape in `tools/cli/payout.example.json`. Choose a unique business run reference. `npm run payouts -- run payout.local.json` estimates the batch; append `--execute` after review. `npm run payouts -- status BATCH_ID` shows individual results. A batch may settle in several transactions; each failed recipient shows its reason. A run reference never pays twice, so retry failed recipients from the dashboard.

**Programmable invoices:** `npm run invoice -- create inv-001 0.10 EXPIRY` previews a request; replace `EXPIRY` with a future time such as `2027-01-31T18:00:00Z`. The payer needs their own devnet wallet with test USDC. Append `--execute` to create it. Privately send the hosted link to the payer, who must approve payment. `npm run invoice -- status REQUEST_ID` checks provider status and available chain evidence. Do not publish link tokens. Record invoice IDs in your application.

**Agentic payments with pay.sh/x402:** install the official [pay CLI](https://pay.sh/docs/toolchain/install), then start a payment-enabled Codex session from a real terminal:

```sh
pay --version
npm run agentic
```

The launcher is pinned to the locally tested `pay 0.17.0`, forces the funded sandbox and x402, and refuses CI, non-interactive terminals, `NO_DNA` and inherited `PAY_*` overrides. pay.sh owns the separate ephemeral wallet and displays the payment authorization. Review the service, recipient, stablecoin amount and sandbox network before approving every call. Stop the session if the quote is unclear or changes.

The launcher deliberately inherits the terminal instead of piping pay's output into the web demo. In pay 0.17.0, the built-in fetch command does not expose a stable quote-only/quote-binding interface, while non-TTY operation enables automation. The local web page remains the example control plane for SDP transfers; it must not imply that an earlier browser preview authorizes a later, different x402 challenge.

**Subscriptions:** copy `tools/cli/subscription.example.json` to `subscription.local.json` and fill in the registered recipient. `npm run subscription -- create subscription.local.json --execute` stores a schedule; it does not pay. Use `npm run subscription -- status ID` to review terms and its `updatedAt` value. Activate with `npm run subscription -- activate ID UPDATED_AT activation-001 --execute`. The first collection is due on activation by default; check whether it has already been collected before trying a manual collection. `npm run subscription -- collect ID UPDATED_AT collection-001 --execute` requests a due collection only. Cancel with `npm run subscription -- cancel ID cancellation-001 --execute`; cancellation also works before activation. `status` shows `pausedReason` for a paused schedule and `tokenApproval` for a canceled one; check that the approval ends up `revoked`, or `kept` only because another schedule still uses it. These are outgoing schedules from a managed wallet, not arbitrary charges against external wallets.

## Stablecoin Ops Desk example

`npm run web` starts the **Stablecoin Ops Desk** at http://localhost:8787 (set `WEB_PORT` to change it). Open `/guide/` for the standalone hackathon brief, build directions, judging criteria and resources. The approval workspace shows your wallet and walks a payment through check, approval and confirmation. The server listens on your own computer only, keeps the API key out of the browser and sends nothing until you press **Approve and send**. Each payment is recorded in the ignored `runs` folder first, so a restart repeats the same payment and never creates a new one.

The separate `templates/stablecoin-frontend/` folder is a no-network, copyable UI starter with example buttons and operational states. To build on the complete Ops Desk example, put your own rules in `examples/stablecoin-ops-desk/policy.ts`: the server calls it when a payment is checked and again when it is approved. Add payouts, invoices or subscriptions by following the same pattern in `examples/stablecoin-ops-desk/handler.ts`.

## Retrying safely

- Repeat an operation with the same reference and the same inputs. Never choose a new reference while the outcome is unknown.
- SDP keeps idempotency keys for 24 hours. Transfers, payout batches and subscriptions still recognise their reference after that. Invoices and recipient registrations do not: repeating `invoice create` a day later makes a second invoice.
- A new or rotated API key does not inherit this protection. Check the original record before repeating anything sent with the old key.

## Build your product

Import the functions in `src/payments/` into your own server-side application. Use a UI if it helps your demo. Do not expose the SDP key to a browser. Add your own business rules, customer experience and approval workflow. The starter deliberately does not solve any product use case. For AI-assisted development, read `AGENTS.md`; optional project MCP configuration connects supported coding assistants to official Solana documentation. See [Solana Skills](https://solana.com/skills) for current setup instructions.

## Submission

Show a working devnet prototype, a public transaction signature, a repository with reproducible instructions and a credible financial use case. Explain who needs it, why existing products are insufficient and how you would deploy it. Cap and Tino score real-world importance, prototype quality, originality, technical and research depth, and commercial or deployment potential. No points merely for running the starter.

## Limits

Devnet test USDC only, ten recipients per demonstration and a 100-USDC per-operation cap. These are example safeguards, not a security boundary or an aggregate budget. No automatic mutation retries. Keep original operation IDs and request inputs. SDP APIs are changing; check the dashboard and current docs when errors occur. Read-only RPC inspection reports finality and optional net credit/reference presence, not comprehensive invoice or ledger verification.

**Validation status:** the tests run offline against synthetic fixtures. The payment workflows and dashboard steps have not yet been validated end to end against a live SDP project. The agentic launcher and its safety checks are tested offline against `pay 0.17.0`; no paid sandbox call has been made during automated validation. Treat this as a reference implementation and check every live result separately.

Resources: [payments.org](https://payments.org/), [SDP API](https://platform-devnet.solana.com/docs/reference/api), [pay.sh](https://pay.sh/), [x402](https://docs.x402.org/), [Solana Pay](https://solana.com/developers/docs/tools/solana-pay), [Request for Startups](https://solana.com/request-for-startups).

## Licence

[MIT](LICENSE).
