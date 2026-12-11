# How to use QAgent

QAgent helps a small business pay people safely. It does two jobs:

1. **Pays supplier invoices for you.** An AI reads the invoice. A vault (a smart contract that holds your money) then decides whether to pay. It only pays suppliers you registered, under the right name, within your limits.
2. **Lets riders pay shops with no signal.** You set money aside for a shop. Your rider pays with a fingerprint, even offline. The shop can accept it because that money is already saved for them.

This runs on QDay's Aevum **test network**. The money (tUSD8) is test money with no value.

## Words you'll see

| Word | What it means |
|---|---|
| Vault | Your business account on the blockchain. Only you control its rules. |
| Owner | You, the business. Your wallet sets the rules. |
| Agent | The assistant that reads invoices and pays them, only within your rules. |
| Payee / supplier | Someone you've registered to be paid, like Mama Nkechi Provisions. |
| Credit line | Money set aside in the vault for one shop. Nobody else can spend it. |
| Voucher | A signed payment the rider gives the shop, like a cheque. |
| Passkey | A key kept inside your phone, unlocked by your fingerprint, face or screen lock. |
| Redeem | The shop sending its vouchers to the vault to get paid. |

## Just looking? (no wallet needed)

Open **[Try it](https://qagent-testnet.vercel.app/try)**.
1. Pick a fake invoice, like "Bank details changed".
2. See that the vault refuses to pay, even though the AI was fooled.
3. Scroll down and try the offline voucher example.

## If you're the business owner

1. **Connect your wallet** with the Connect button, on the Aevum test network.
2. **Rules:** register your suppliers, set the most the agent may pay at once and per day, and set the amount above which it must ask you.
3. **Dashboard:** see what the agent paid, refused, or is waiting for you to approve. Approve or reject there.
4. **Phone alerts (optional):** on the Dashboard, tap "Notify me on this phone". You'll be told when a payment needs you, a payment to a wrong wallet is blocked, or vouchers come in unusually fast.
5. **Lost rider phone:** Rules → Riders' phones → switch that phone off. It gets no new credit; vouchers the shop already accepted still pay.

## If you're a rider (Pay)

1. Open **Pay** on your phone and tap **Create passkey**. Copy your key and send it to the business.
2. The business opens a credit line for you at a shop.
3. At the shop, while you still have signal, scan the shop's code once.
4. With or without signal: enter the amount, tap **Sign with fingerprint**, and show the code to the shop.

## If you're a shop (Get paid)

1. Open **Get paid**, enter your shop address, and tap **Save line to this phone** while online.
2. When a rider shows a code, scan it. The phone tells you if it's safe to accept, even offline.
3. When you're back online, your vouchers are sent for payment by themselves, or tap **Redeem**.

Use one phone per credit line. Two shop phones offline can't see each other's vouchers.

## When something goes wrong

| What you see | What to do |
|---|---|
| "Aevum didn't answer" or "network was slow" | The test network is busy. Wait a minute; nothing is lost. |
| "No line for this phone's key" | The business hasn't opened a credit line for your passkey at that shop yet. |
| "Don't accept" on the shop phone | The voucher is copied, edited, too big, expired or from another phone. Ask for a new one. |
| A payment is "waiting for approval" | It's above your approval amount. Approve or reject it on the Dashboard. |
| Notifications don't arrive | Allow notifications for the site. On iPhone, add QAgent to your Home Screen first. |

For developers, see [DEVELOPING.md](DEVELOPING.md).
