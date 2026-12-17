# Budget Calendar

A personal cash-flow calendar. Connect your bank (or import its files), add what repeats, and see on a month grid exactly what your balance will be on any day ahead — plus where your money goes, what you can safely spend, and when your debts are paid off. It runs entirely on your computer, as a Mac or Windows app. There's no account to create and nothing to sign up for.

> **Not financial advice.** Budget Calendar shows your own numbers and projects them forward; forecasts, payoff plans and AI write-ups are estimates that can be wrong. Check anything important with your bank before you act on it. Free software under the [MIT License](LICENSE), provided as is, with no warranty.

**Your data stays on your computer.** Transactions, balances and settings live in a database on your computer, and the app only listens to your own computer. Things leave it only through services you connect yourself: your bank feed comes from SimpleFIN; if you turn on AI, the service you connect (Claude, through Anthropic or Amazon Bedrock, or OpenAI) sees only what each feature needs (masked descriptions and totals for reports and the Monday check-in, the matching transactions when you ask the chat, receipt pictures you add), never account numbers or your name; and alert emails go out through your own Gmail.

*Working on the code? See [docs/DEVELOPING.md](docs/DEVELOPING.md).*

## Getting it

Download the installer for your computer from the project's **Releases** page: for a Mac, **Budget Calendar-…-arm64.dmg** (Apple Silicon — M1 and later) or **Budget Calendar-….dmg** (Intel); for Windows, **Budget Calendar Setup …exe**.

- **Mac:** open the .dmg and drag Budget Calendar to Applications. The Mac app isn't signed by Apple yet, so the first time it needs your OK:
  1. Open Budget Calendar from Applications. The Mac says Apple couldn't check it for malware. Click **Done**.
  2. Open **System Settings → Privacy & Security** and scroll down to the message about Budget Calendar. Click **Open Anyway**, enter your Mac's password, then click **Open Anyway** again.

  After that it opens normally. (On macOS 14 or earlier, you can instead right-click it in Applications, choose **Open**, then **Open** again.)
- **Windows:** run the installer. Windows may say it "protected your PC" because the app isn't signed: click **More info → Run anyway**. It installs for you alone (no administrator needed) and updates itself when a new version is published.

On Windows everything works except reading receipts from a folder, which uses the Mac's own picture tools (adding receipt pictures on the Receipts page works everywhere).

## The app on your computer

- **A window, and an icon that stays.** Closing the window doesn't stop Budget Calendar: it keeps running in the menu bar (Mac) or the system tray (Windows), so the scheduled bank sync, the morning email and receipts carry on. The icon's menu has **Open Budget Calendar**, **Sync now** (your linked accounts, at once, with a notice saying what came in) and **Quit** (which lets AI work already paid for finish first). Opening it again while it's running just brings the window back.
- **Notifications.** Once a day, from the hour set in **Settings → Email alerts**, anything that needs a decision (a low balance ahead, a bill due tomorrow, something overdue, a subscription that went up) appears as one notification on your computer; clicking it opens the app. It needs no email setup and is on from the start; untick **Show a notification on this computer** in Settings to stop it.
- **It opens when you log in** — in the menu bar, without a window — unless you untick it in **Settings → General**.
- **Links** to anywhere else (a store's page, Google's sign-in) open in your browser.
- **Updates** (Windows): a new version downloads in the background and installs when you quit, or right away from **Restart to update** in the icon's menu. Your data is backed up first.

## Walkthrough (2 minutes)

A fresh install opens on a **welcome** with three steps, each one skippable (**Skip setup** ends it; everything in it is also in Settings):

- **Your accounts:** connect your bank through SimpleFIN (about $15 a year, paid to them; new transactions come in by themselves), import a file from your bank's website (free), or **Try the demo** to look around a made-up household first.
- **AI (optional):** an Anthropic, OpenAI or Bedrock key for report write-ups, the chat, receipts and categorizing. Pay as you go, billed by that service.
- **Email alerts (optional):** your Gmail and an app password (free; Gmail needs 2-Step Verification on). The daily email is turned on when you finish, unless you untick it.

It doesn't come back once finished or skipped; an empty calendar offers **Get started** to open it again.

1. Click **Sync bank** to pull your accounts and transactions from your bank (see *Bank sync* below), or import a file downloaded from your bank's website (see *Older history*): accounts come from one or the other, never typed in by hand. **⋯ → Accounts** in the header — or **Rename or manage accounts…** at the bottom of the account picker, or **Settings → Accounts** — renames one, sets its type, or deletes it (with all its data, after a confirmation). Settings is in sections down the side (General, Accounts, Bank, AI, Chat & Cal — named after the chat if you rename it — Email alerts and so on), and buttons elsewhere in the app open the right one.
2. Click any day to add a one-off transaction; click an entry to edit or delete it.
3. Open **⋯ → Recurring** to create a biweekly payday or a "monthly on day 31" bill; dashed chips project it on every future month you page to.
4. Use the header account filter to view **All combined**, one account, or several: tick the accounts you want, or press **Only** beside one to see just it. The running balance, safe to spend, search and the spending report follow the filter. Whatever you pick is remembered and becomes the default the next time you open the app (in any browser — it is stored with your settings); ticking every account is the same as All combined, so new accounts join it as they arrive.

## Getting around

The header has two rows. The first is the same everywhere: four sections — **Calendar**, **Reports** (Spending, Budgets, Debt burn-down, Net worth, Year in review, Subscriptions, Receipts), **Plan** (Forecast, Debt payoff, Shop Local) and **Chat** — then the account you're looking at, **Sync bank**, and the **⋯** menu for Accounts, Recurring, Settings and Demo mode. The second row belongs to the page: on the calendar, the month (‹ › to step, **Today** to come back, or click the month to pick one), safe to spend and search; in Reports and Plan, that section's pages. Each section reopens on the page you last used in it.

**When something stops working**, a slim notice under the header says so: the daily email couldn't be sent, the AI service turned its key down, your bank says a connection needs attention (or the last sync didn't work), or the automatic backups haven't been made for a few days. Each one has a button that opens the part of Settings where it's fixed, and **Hide** puts it away until you next open the app. It goes away by itself once the problem is put right — a test email that goes out, a new key, a sync that comes back clean. Checking costs nothing: the app looks only at what it already knows, never asking your bank, Gmail or the AI service. The demo never shows it.

On the calendar, a day with more entries than fit shows **+N more**, which opens the whole day. The arrow keys move between days and Enter opens one. On a phone-sized screen the month becomes a list of days instead of a grid.

## Bank sync (SimpleFIN)

Pull transactions straight from your bank through [SimpleFIN Bridge](https://beta-bridge.simplefin.org/).

1. At SimpleFIN Bridge (about $15 a year, paid to them), connect your bank and create a setup token.
2. In **Settings → Bank**, paste the token and click **Connect**. The app trades the single-use token for a connection right away (one request to SimpleFIN) and keeps only the connection, in the settings file on your computer; a token that doesn't work saves nothing. Then click **Sync bank → Check bank**.
3. Bank accounts not seen before are marked **New** and are added as new accounts; pick **Leave it out** for any you don't want (remembered), or an existing account to sync one into. Click **Sync**.

**Adding a card or account later** (say a new credit card): sign in to [SimpleFIN Bridge](https://beta-bridge.simplefin.org/), add the bank as a new connection, then click **Sync bank → Check bank → Sync** here. Pick **Last 90 days** the first time to bring in its history. The automatic sync never adds accounts, so this one manual sync is needed.

Behavior worth knowing:

- **The connection stays private.** It's kept in a settings file only the app's own server reads, and no screen or answer ever shows it. **Settings → Bank → Disconnect** forgets it here; to end it at SimpleFIN too, remove the connection in SimpleFIN Bridge.
- **Re-syncs are idempotent**: rows are keyed by the bank's transaction id. A bank row with the same amount as a transaction you typed in or imported, within three days of it, is treated as that transaction (one for one, closest date first), so a payment you entered ahead of time isn't counted again when the bank posts it.
- **The bank's balance wins**: each sync sets the account's starting balance / as-of date to the balance the bank reports; earlier days are back-computed from it.
- **Pending transactions are ignored until they post**, which for card purchases usually takes one to three business days. SimpleFIN Bridge also refreshes from each bank only about once a day. So the last day or two are often missing from the calendar: that's the bank feed catching up, not lost data.
- Loans and credit cards arrive with negative balances — choose **Leave it out** for accounts you don't want in the "All combined" balance.
- **Account type follows the bank**: an account whose balance is owed is treated as a debt (Plan → Debt payoff), one that holds money as a deposit account (safe to spend, overdraft warnings). It's re-checked after every sync from the account's last three months of balances, not one day's — a card linked while paid off becomes a debt once it's used, but checking that's overdrawn for a bad week stays checking. To decide yourself, open **Accounts → Edit → Type**; your choice then sticks.
- **Automatic sync**: once an account is linked, the app re-syncs linked accounts every 12 hours while it's running (in the menu bar or tray counts), counted from the last sync of any kind (so a manual sync resets the clock); it checks whether one is due every 15 minutes. Choose how often in **Settings → Bank** (every 6 or 12 hours, once a day, or off); it applies from the next check, no restart. It never creates accounts on its own — new bank accounts wait for you in the Sync bank dialog, which also shows the last run.
- SimpleFIN allows roughly 24 checks a day and recommends ranges of 45 days or less, so the app asks your bank only when you click **Check bank** or for the scheduled sync — never on page load.
- **"Connection to … may need attention"**: when your bank says this on a sync, the app shows it under the header until a sync comes back without it. It's fixed at SimpleFIN, not here: sign in to [SimpleFIN Bridge](https://beta-bridge.simplefin.org/), reconnect that bank, then sync again.

## Older history (OFX import)

Bank sync reaches back only about 90 days. For more history — or instead of bank sync — download your bank's **OFX** export (QFX or QBO are the same format) and open **Accounts › Import history (OFX)**. You can pick several files at once.

1. Pick the file. The app shows each account in it by its last four digits, the date range, and which of your accounts it goes into (the one it overlaps, or the one named with the same digits). You can change that — or choose **New account**, which makes the account from the file: named from it ("Your Bank – Checking (1234)"), a card or credit line as a debt, and starting from the balance the file reports on its last day, so the running balance on that day is your bank's. When none of your accounts matches, New account is already chosen.
2. It says how many transactions are new and how many are already there, then **Import** adds only the new ones.

Nothing is counted twice. The bank's own transaction ids stop the same file, or two overlapping files, from importing a transaction twice, and anything the bank sync already brought in is recognized by the same amount within three days. New kinds of transactions are categorized in the background, like after a sync. An account made from a file can later be linked to the bank: in **Sync bank**, choose *Into: that account* for it. Transactions it already has aren't added again, and from then on the bank's balance anchors it.

**Undoing an import:** **Accounts › Imported history** lists each import (one per file and account) with its dates and count. **Remove** takes out one import with all its transactions, or tick several and **Remove selected**. Synced transactions are never touched, and a removed file can be imported again. To delete a single transaction, click it on the calendar and choose **Delete…**.

## Readable descriptions

Banks describe transactions for machines: `WITHDRAWAL POS #734490 HY-VEE MAPLE GRO HY VEE D MAPLE GROVES KS`. The calendar shows what it means instead — **Hy-Vee** — with the useful context (*Card · Maple Groves, KS*) in the agenda and day views, and the bank's original text one hover away.

- Strips channel prefixes, terminal/store numbers, phone numbers, URLs, street addresses, payment-processor tags (`SQ`, `TST`, …), corporate suffixes, and your own name on ACH rows.
- ACH rows become *company · what it was* ("Acme Corp · Payroll"); transfers name your actual account ("Transfer to Emergency Fund · Loan advance"); fees, dividends, checks and mobile deposits get plain labels.
- City names are **learned from your own transactions** (rows where a store number or street address proves where the merchant name ends), so it adapts to wherever you shop — there is no built-in city list.
- It is display-only: the stored description is never changed, and anything you typed yourself is shown exactly as written. Open a transaction to see (or reword) the original.
## Finding a charge

Type in the **Search charges** box in the header (or press `/`) to search your whole history, not just the month on screen — e.g. `sunrise` to see every time you paid Sunrise.

- Matches the bank's text, the clean merchant name and category the AI report learned (so `church` or `fitness` work even when the bank never wrote those words), your own categories, or an exact amount like `45.99`.
- Spacing, punctuation and case don't matter: `hy vee`, `hy-vee` and `hyvee` are the same search. Several words must all match.
- Results are newest first, grouped by month, with the number of matches and their total. The list shows the latest 200; the count and total always cover every match. Click one to jump the calendar to that day; matching entries are ringed on the calendar while the search is active. `Esc` closes the list, and again to clear.
- Search follows the account filter: with one or several accounts picked it searches just those.

## Safe to spend

The calendar header shows one number: **how much you can spend before your next paycheck** without your balance dropping below your low-balance threshold. It counts the bills and pay that are scheduled between now and then, and deliberately leaves your everyday spending out — that's the money this number is for. Money being set aside for [savings goals](#savings-goals) is held back too. Hover it to see the tightest day and why. It follows the account filter; with "All combined" it uses the accounts that hold money, never card balances.

"Your next paycheck" means real pay — money in at least monthly, and a meaningful share of your biggest paycheck (a second earner's smaller check counts). A few cents of savings interest or a small weekly transfer still lands on its day, but doesn't cut the window short.

## Debt payoff

The **Plan → Debt payoff** page plans the payoff, month by month.

- Every connected debt is listed with what's owed, its interest rate and its minimum. Rates are read off the interest each account has actually been charged; a loan's minimum is its steady monthly payment, and a card's is the usual 1% of the balance plus a month's interest, at least $25. Anything estimated is labelled, and you can overwrite it. A loan whose interest never appears as its own line (most car loans) asks you for its rate.
- Set how much goes to debt each month (it starts at the pace you've been paying) and choose **highest rate first** — the least interest — or **smallest balance first** — the quickest wins. It shows when each debt clears, the debt-free month, and the total interest, and says how the other strategy compares.
- **What if** you put more toward it: enter an extra amount and see how much sooner and how much less interest.
- It flags lenders you pay from checking that aren't connected (so the plan can't see them), and credit lines that read $0 but are being drawn and repaid between paydays. A lender counts as connected when its payments show up on a connected card (the same amount within a week), so a store card paid under its bank's name (a department-store card paid to "Synchrony", say) isn't flagged once it's connected.
- Rates can be typed as `7.25` or `7.25%`; anything it can't read is pointed out rather than ignored. Tabbing through a box without typing saves nothing.
- If the budget can't outrun the interest, it says the balance never clears and shows the next year's interest (a lifetime figure would be meaningless).
- **Not a debt?** Click the account's name at the bottom of the page; to change it back, use **Accounts → Edit → Type**.

## Forecast

The **Plan → Forecast** page lays out what is expected to come in and go out over the months ahead.

- It finds what repeats in your own history — paycheques as well as bills — and proposes each one. Something that has stopped (silent for two of its cycles) isn't proposed.
- Untick an item and the figures update immediately. The choice is remembered, and safe to spend and the email alerts leave that item out too. Its payments still count, averaged in with the irregular money.
- **Add to the calendar** turns the ticked items into recurring entries, so the calendar draws them and its running balance accounts for them.
- Totals also include the part with no fixed date: your irregular income and your everyday spending (groceries, meals, shopping), each averaged from the last 90 days. Without those, a forecast built from bills alone shows a surplus that never arrives.
- **Month by month**: each row shows In, Out, **Cards & transfers** (card and loan payments, and moves between your own accounts: not spending, but they move the balance) and **Net**, the change in the balance. In − Out + Cards & transfers = Net, and Net is exactly the end balance minus the one before. The current month is the whole month: what already happened (shown under each figure as "so far") plus what's still expected from tomorrow on. Today counts as happened, so it isn't also estimated. "Expected each month" averages whole months only.
- The **low point** is the day the balance is projected to be at its lowest. If it falls below your low-balance threshold you get a warning with the date — this is the number that predicts an overdraft fee.
- It recognizes weekly, every-two-weeks, twice-monthly, monthly, and every 2/3/6/12 months (quarterly insurance, annual renewals). A bill paid on a different day each month still counts as monthly. Long cadences can qualify on two sightings for bill-like categories, and are marked "less certain".
- **Needs attention** lists bills that usually go out by now and haven't, and paychecks that usually arrive by now and haven't — before the late fee or the shortfall.
- **Everyday spending** breaks the undated part down by category and shows how far a month can swing.
- A bill paid early (up to about two weeks) is not projected a second time on its due date — on the forecast or on the calendar. A payment only counts for the bill it belongs to: the same payee, and the nearest due date. A lunch that happens to cost what a subscription does doesn't pay it.
- A recurring entry you typed yourself ("Rent") is matched to the bank's own name for the payee from their shared history, so it isn't proposed again under the bank's name.
- **How right was the forecast?** For each of the last three whole months: where the forecast said the month would end (as it stood the day before the month began) beside where it really ended, and how far off it was. A month is skipped when one of the accounts in view was connected after it began.

### What if

The **What if** card on Plan → Forecast tries something against the forecast before you commit to it: "a $600 car payment", "$300 less each month", "a $2,000 repair in March".

- **Add what you're considering:** a name, **Every month** or **One time**, **Money out** or **Money in**, an amount and a day (the day it happens, or the day it starts).
- **See the difference.** A table shows where each month ends as planned and with the what-if, and the line above it says how low the balance would get and whether that's below your low-balance threshold.
- **Try several at once** (up to eight); they add up. **Remove** takes one away, **Clear all** starts over.
- **Nothing is saved.** A what-if never touches the calendar, the forecast's own figures, safe to spend or your emails, and it's gone when you leave the page. If you decide to go ahead, add it as a recurring entry or a savings goal.

### Occasions: birthdays and anniversaries

The **Occasions** card on Plan → Forecast holds the dates you spend money on every year. Each has a name, a day, a budget and the account it's spent from.

- **On the calendar and in the forecast.** Each occasion shows on its day like any planned item. The forecast, safe to spend and the low-balance warnings all count it.
- **When to set money aside.** Each occasion's budget goes aside in one month: the month before it, or earlier (up to six months) when several fall close together. Three July birthdays are funded in April, May and June instead of all in June. The card's title says what to set aside this month (or when the next set-aside is), and a schedule lists each month's amount and what it's for.
- **One savings account is enough.** The schedule only says how much to move each month. Put it all in one savings account (a "Christmas Budget"-style account works) and spend from it when the day comes.
- **The plan stays put.** It's worked out from the dates alone, so it doesn't reshuffle from one month to the next. Once an occasion's month has passed, its money is taken as set aside. The exception is an occasion added after its month had already gone by: that one is due this month.
- **Counted once.** Occasion spending is already in your history (the gifts, the dinner out), so the forecast takes each past occasion's budget out of the everyday-spending average and counts it on its own day instead.
- **Not a bill.** No purchase "pays" an occasion, it's never marked overdue, and no "bill due" email goes out for it. It isn't listed under Recurring either.

### Savings goals

The **Savings goals** card on Plan → Forecast is for something you need an amount for by a date: a trip, a down payment, a new sofa. Each goal has a name, an amount, the day the money is needed and the account it's kept in.

- **On the calendar and in the forecast.** The goal shows on its day as the money going out, once. If the plan can't afford it, the forecast's low point shows that months ahead.
- **What to set aside.** The amount is spread evenly over the months from the one you added the goal in to the one before its date. The card's title says this month's total; each goal shows its share, how many months are left, and a bar of how far along the plan is.
- **Safe to spend leaves it alone.** The shares through this month are held back from **Safe to spend** (hover the number to see how much), so money meant for June doesn't look spare in March.
- **The app can't see envelopes.** It doesn't know whether you moved the money, so a month that has begun counts as set aside. If you already have part of it, enter only what's left to save.
- **Not a bill.** Like an occasion, a goal is never overdue, gets no "bill due" email and isn't listed under Recurring. Once its day has come it stays on the card until you remove it.

## Budgets

**Reports → Budgets** sets a monthly limit for one kind of spending, like weekday lunches out, and shows how the month is going: spent so far against the limit, what's left, the pace, every purchase that counted, and the months before.

- A budget counts purchases by what they look like, because a shared card can't say who paid: some **categories**, optionally only some **stores**, optionally **weekdays only**, and optionally **the most one purchase can be** (so a family dinner isn't counted as a lunch). Refunds lower the total; moves between your own accounts never count.
- **Its own email**, separate from the daily one: on Mondays with the month so far, and once a month each when it passes 80% and if it goes over. Every purchase is listed and nothing else about your money is, so it can go to the person the budget is for. Leave **Send to** empty to send it to yourself until you're ready; **Send email now** shows you what it looks like.

## Debt burn-down

**Reports → Debt burn-down** charts what you owe on connected cards and loans over time: month by month so far (solid), then where the payoff plan takes it (dashed), down to the month you're debt-free.

- **Play with it:** drag **Paying each month** or switch between **Highest rate first** and **Smallest balance first**, and the chart, the debt-free month and the interest still to pay update on the spot. It starts at the pace you're already paying (Plan → Debt payoff's default) and nothing is saved. **Back to your pace** resets it.
- **Total**, **By lender** or **By debt**: one line for everything; a stacked band per account, grouped by the company you owe (a credit union's car loan, card and credit line sit together under its name; the top edge is the total, and hovering shows each lender's total with its accounts); or one line per card or loan. It opens on all the history you have, including statements you imported; **1 year** and **2 years** zoom in. Hover (or focus the chart and use the arrow keys) to read any month, with the debts not tracked yet named; **Show as a table** lists every month.
- A card's history starts when it was connected. Until every debt is tracked, the total is drawn in gray and the tooltip says which debts it leaves out, so connecting a card never looks like new debt. Importing older statements (Accounts → Import history) fills it in.

## Net worth

**Reports → Net worth** shows what your connected accounts hold, minus what your cards and loans owe, at the end of each month, with this month as of today.

- **The tiles:** net worth today (with what's held and what's owed), the change since last month, over a year, and since the first month every account was counted.
- **The chart:** one line, month by month. Hover it, or focus it and use the arrow keys, to read a month's net worth with what was held and owed.
- **The table:** every month's held, owed and net worth; tick **Show each account** for each account's own balance.
- **Only what's connected.** A home, a car or investments that aren't accounts here aren't in it. It always covers every account, whatever the header's account filter says.
- **Accounts connected later.** An account counts from the month of its first transaction. Months before that are drawn in gray and marked "not every account yet", and no change is measured from them, so connecting a savings account never reads as money appearing. Importing older statements (Accounts → Import history) fills those months in.

## Year in review

**Reports → Year in review** puts a whole year on one page. Pick the year at the top; it opens on this one.

- **Came in, went out, kept:** the same totals as Reports → Spending for that year, and what share of your income you kept. Transfers and card payments count as neither.
- **Beside the year before:** each figure says how it compares. A year still under way is compared with the same days of last year, never with a whole year. If your history doesn't go back to the start of the earlier year, there's no comparison rather than a misleading one.
- **Where it went:** your biggest spending categories, each with the change from the year before, plus what fees and interest came to.
- **Month by month:** what came in, went out and was kept each month, with the best month and the one you spent most in.
- **Biggest stores and purchases.**
- **Debt and net worth:** where each stood at the end of the December before and at the year's end (or today). This needs every account's history from that December; see [Net worth](#net-worth).

It covers every account, uses no AI, and saves nothing.

## AI spending reports

The **Reports → Spending** page asks an AI model to categorize your transactions and explain what the numbers say. The chat and receipt reading use the same connection.

1. Open **Settings → AI**, pick a service, paste its key and click **Save key**. The key is checked first (by listing the service's models, which is free): a key the service refuses is not saved, so a typo never replaces one that works. A good key is saved in the settings file on your computer, never shown again, and never sent anywhere but that service. No restart is needed. (If the service can't be reached to check, the key is saved and the app says so.)

   | Service | Key from | Notes |
   | --- | --- | --- |
   | **Anthropic API (Claude)**, recommended | [console.anthropic.com → API keys](https://console.anthropic.com/settings/keys) | Pay-as-you-go on your Anthropic account. |
   | **OpenAI** | [platform.openai.com → API keys](https://platform.openai.com/api-keys) | Works for everything. The app's instructions were written and tested with Claude, so Claude does best. |
   | **Amazon Bedrock (Claude)** | AWS console → Bedrock → API keys | Also takes an AWS region; newer models aren't in every region (us-east-1 has them all). Short-term keys expire. |

   **Settings → AI → AI model** then lists the models that service offers your account (for OpenAI, the chat models that can use the app's tools) and switches every AI feature to the one you pick, from the next request on. **Default** is the service's own default model.

   Keys for several services can be saved at once. **Use this service** switches to one whose key is saved (it stays greyed out, with a note, for one that has none, so the AI never ends up disconnected); **Remove key** forgets one. On Bedrock, change the region and click **Save region**.
2. Open **Reports** and pick a period — any of the last twelve **months**, or a trailing window (30 / 90 days, 6 / 12 months). The figures appear instantly: they are calculated live from your transactions, so switching periods is free and never calls the AI. The report follows the accounts picked in the header: one or several show only their spending and income, **All combined** the whole household. A write-up belongs to exactly the accounts it was run for, so run analysis once per selection you want explained.
3. Click any row in **Spending by category** to open it: first **by store** (what Target, Walmart, Amazon… each cost, biggest first, with refunds netted out), then every transaction, newest first. Click a store to narrow the list to it; click a transaction to jump to that day on the calendar.
4. Click **Run AI analysis** for a written summary, subscriptions, anomalies and suggestions for the period you're viewing. It runs in the background and is saved, so you only pay for it once per period. (The very first run also categorizes every kind of transaction, about five minutes; after that, a minute or two.)
5. If the AI got one wrong, open its category, click **Recategorize** on any such transaction, and set the right merchant name and category. The fix is about that *kind* of transaction, so it covers every one like it — past and future — and the AI will never change it back. (Bank text is often cut off: `SUNRISE FAMILY CH` was a chiropractor, not a church.) When the same bank text covers two different things — a card app's monthly fee and the money you load onto the card — pick **Only ones for exactly $…** instead: that amount gets its own category, now and whenever it comes again, and the other amounts keep following the rest.
6. New transactions are categorized automatically after each bank sync, in the background — the sync doesn't wait for it, and the categories appear when it's done. Only kinds of transaction the AI has never seen are sent, the new ones first — usually a handful a day. If the AI fails, syncs leave it alone for an hour. Switch it off in Settings if you'd rather run it by hand.
7. Optionally **Apply categories** to write them onto your transactions — only ones you haven't categorized, and never low-confidence guesses.

What you get: income / spending / net, spending by category, month-by-month, top merchants, largest purchases, detected subscriptions and their monthly cost, things that stand out, anomalies, and concrete suggestions.

How it treats your data:

- **The model never sees your raw transactions.** Descriptions are reduced to their shape first — every digit masked, your name removed from ACH rows — and rows that differ only by numbers are sent once. For the written analysis it receives totals, not rows.
- **Every figure is calculated by the app**, not the model, so the numbers are exact; the model only categorizes and interprets.
- Each kind of description is classified **once** and remembered, so later runs only pay for what's new plus the write-up.
- Transfers between your own accounts and credit-card payments are excluded from income and spending (otherwise a card payment *and* the purchases it paid for would both count).
- Your own categories always win over the AI's.
- **You can rewrite what the AI is told.** **Settings → AI → Prompts** holds the instructions for each job: **Categorizing**, **Report write-up**, **Monday check-in** and **Reading receipts**. Each opens on the built-in text. Edit it and **Save**, and your version replaces the built-in one from the next time that job runs; **Reset to built-in** puts it back. Under each, the app shows the rules it always adds after your text, whatever it says: what isn't spending (transfers, card payments) or income (refunds), not guessing at cut-off names, using only the exact figures, never copying card or account numbers off a receipt, and answering in the format the app reads. So an edit can change the tone or the focus but can't break the job or the figures. Categories already learned keep their category after an edit (use **Recategorize** for those). The Monday check-in is written once a week for each version of its prompt, so an edit shows in the next email or test email.
- Every transaction shows the category it counts under, on the calendar as well as in reports. Open one and the Category box is a dropdown of the same categories the AI uses; when the category came from the AI it says so, and saving makes it yours. To change every transaction like it instead of just that one, use **Recategorize** on the report.

## Chat

The **Chat** section answers questions about your own money in plain language: *"How much did we spend eating out in August?"*, *"What's due before payday?"*, *"When is the Northwind card paid off if I add $300 a month?"*, or *"How do I add a new card?"*.

- **It looks things up instead of guessing.** The model picked in **Settings → AI → AI model** searches your transactions, period summaries, balances, the forecast, your debts, your repeating bills, pay and occasions, and the items on your receipts. The app computes every figure, with the same code as the Calendar, Forecast, Debt payoff and Reports pages, so the chat can't disagree with them. It never does sums in its head; it has a calculator for that. Under each answer, **Looked up** lists what it checked.
- **Conversations are kept.** Follow-up questions carry the conversation so far. **New chat** starts fresh, older ones stay in the list, and **Delete** removes one. Very long conversations shorten their oldest lookups first.
- **Your own instructions.** **Settings → Chat & Cal → Chat instructions** adds your instructions (tone, goals, what to flag) after the app's built-in ones, which you can read there too. The chat's **Instructions** button opens it. When the two conflict on accuracy, the built-in rule wins: never invent a figure.
- **What the model sees.** A short snapshot with every answer (each account's name without its number, today's balance, its interest rate and last transaction date, how far your history goes back, your threshold and the category list), and what its lookups return: dates, amounts, categories, merchant names, and account names with their numbers removed. Bank text has its digits masked and your name removed, as for categorizing. It can't change anything in the app.
- **Cost.** A question is one model call, plus one per round of lookups (at most 8 rounds, then it must answer). Nothing is sent to the model unless you ask something; opening the tab or reading old conversations is free.

### Cal

The chat has a personality: **Cal**, who answers as "I", short and warm. Bad news comes plainly and calmly, the next step first, and Cal never shames spending or claims to be a person or a financial advisor. Being right still comes first: the style changes how answers sound, never a figure.

- **Cal's picture is you.** In **Settings → Chat & Cal → Cal's picture**, upload a photo (it's cropped to a square) and, if you like, a short clip of it for each moment: idle, thinking, a nod, pleased, concerned. Make the clips with any image-to-video service: give it your photo and the text shown for each slot (there's a **Copy** button), then upload what it makes (MP4 or WebM, 10 seconds or less, up to 15 MB). Start from a photo with a relaxed face and a closed mouth — a smiling photo smiles in every clip — and have each clip start and end on the photo so it loops smoothly. Idle and thinking repeat; a reaction plays once, through to its end. A slot left empty shows the still photo; with no photo, a calendar page. Your photo and clips stay in the app's database on this computer (so backups include them) and are never sent to the AI or anywhere else.
- **It follows the answer.** While Cal works, the portrait shows the thinking clip, with a small badge for each lookup (🔍 transactions, 🪙 spending, 📅 the forecast, 🧮 a sum, 🧾 receipts). When the answer arrives (the thinking clip first finishes its pass, so it never cuts away mid-pose), Cal reacts to its news: a smile for good news (with a warm glow), a nod for plain or careful news, a gentle concerned look (and an amber ring) for something that needs attention. If the lookups found an overdraft ahead, an overdue bill or a budget over, good news is never smiled at. A new answer appears word by word.
- **Your choice of name, style and motion.** Name (Cal by default), style (**Warm**, **Playful** — a light joke now and then, never about money worries — or **Plain**), and motion: **As my computer asks** (the default: still when your computer is set to reduce motion), **Full**, **Still photo**, or **Off**. The step Cal is on is always written under the messages too, for screen readers.
- **A start.** An empty chat offers three questions worked out from your own data (last month's biggest category, bills coming up, your debts) — by the app, not the AI, so it costs nothing.
- **Around the app, too.** The calendar opens with Cal's line for the day — the single most useful fact: a balance about to run low, something overdue, a bill due tomorrow, payday close, the week's bills, or *Quiet week ahead*. It's chosen once a day. Cal also celebrates, once each, a debt paid off, a budget kept last month and your bank being connected; waits with you while Sync bank or a report runs; and tells you, calmly, when something went wrong. With a photo of Cal, the menu-bar (or tray) icon is a small round crop of it. **Settings → Chat & Cal** has **Show Cal around the app** (untick it to keep Cal in the chat only) and **Sign the Monday email** (Cal's line for the day at the end of the Monday summary; off unless you tick it). None of it asks the AI anything.

## Receipts

The **Reports → Receipts** page reads pictures of your receipts and shows what you bought, item by item.

**On any computer (Mac or Windows):** click **Add receipts**, or drop pictures on the page — photos, screenshots, iPhone HEIC photos, up to 20 at a time. The page shrinks each one to a JPEG itself (HEIC through a built-in decoder, since Windows browsers can't open it) and sends it; PDFs aren't taken there, so save the receipt as a picture.

**On a Mac, also a folder:** receipts saved from the phone to **iCloud Drive › Receipts** are picked up on their own.

1. **Set up once.** Let the app read iCloud Drive: **System Settings › Privacy & Security › Full Disk Access**, turn on **Budget Calendar**, then quit it completely and reopen it. The app then makes the **Receipts** folder in iCloud Drive itself (you can also make it yourself). Until then, Reports → Receipts says what's missing.
2. **Save a receipt.** On the iPhone: **Files › iCloud Drive › Receipts › ⋯ › Scan Documents**, or save a photo there from Photos. HEIC photos and scanned PDFs are fine.
3. **It's read on its own.** The app checks the folder every 5 minutes (or click **Check folder now**). **Settings → Receipts** picks another folder.

Either way, each new picture is read once by the AI: the store, the date, every line item with a category, tax and total. The receipt is then matched to its bank charge by amount and date, allowing for a restaurant tip when the store's name matches. You can change a match by hand.

- **What it shows:** spending by *item* category across your receipts (a Target run becomes groceries, household and clothing), the things you spend most on, and each receipt with its picture and items. The chat can answer questions about receipt items too ("how much did we spend on diapers?").
- **Products:** each item that's a product also says what it is — name, brand, size, pack — when the receipt supports it ("PUR PRO PLN CHKN 30LB" can be Purina Pro Plan Chicken, 30 lb; a brand or size the receipt doesn't show is left blank, never guessed). The same product on another receipt, even read a little differently, is recognized as the same thing — by its barcode when the receipt prints one, else by brand, name and size — and **Bought more than once** lists your repeat purchases. Under **Items**, **Edit** renames a product or fixes its size, **Same product as…** joins two that are really one, and **Not this product** separates a line that isn't. Your corrections are kept for good, even when the receipt is read again. Receipts read before this existed show **Read again** (one AI read) to find their products. This is the groundwork for Shop Local, which will look for local stores selling the things you buy.
- **What the AI sees:** the receipt picture. It's told to copy only the store, date, items and amounts — plus a product's barcode number or the store's item number when printed on that product's own line — never card, member or phone numbers, the receipt's own barcode or names. A product code is kept only when its check digit is right (so a misread or made-up one is dropped), an item number only when short, and whatever it copies, card numbers (even shown as `****1234`), phone numbers, numbers after "member" or "account", and long digit runs are masked before anything is stored. The picture itself stays on this computer.
- **Cost:** one AI read per new picture: at most 20 per upload, and at most 10 per folder check (the rest wait for the next). A copy or a renamed file is recognized and not read again, and so is a picture both added on the page and saved to the folder. **Retry** reads one again, and **Remove** takes it off the list for good.
- **HEIC pictures** are decoded by libheif (LGPL-3.0), loaded only when one is added.

**Amazon orders.** Amazon purchases rarely come with a receipt, so **Import Amazon orders** (on the Receipts page) takes Amazon's order history instead. In your Amazon account, find **Request Your Data** and ask for **Your Orders**; Amazon emails a download link, usually within a few days. Unzip it and pick the order history file (*Order History.csv*, or *Retail.OrderHistory.1.csv* in the older download). The file is read on the page itself: only order numbers, dates, item names, Amazon's product ids, prices and quantities are kept — the addresses and payment card in the file are never read. You see what's in it (shipments, items, dates, how many are new) before anything is saved. Each shipment becomes a receipt (Amazon charges your card per shipment) and is matched to its card charge when the amounts are exactly the same within a few days; a charge Amazon split differently is left unmatched rather than guessed. Every item is a product (the same Amazon product bought again is recognised by its product id), filed under Shopping. Cancelled orders and other currencies are skipped, importing the same file again adds nothing, and **Undo** removes an import. No AI is used, and nothing leaves your computer.

A **JSON file of your orders** works too, such as one made by a browser tool that reads Amazon's Your Orders page: a list of orders, each with its order number, date, total, currency, status and items (name, Amazon product id, quantity and price). It has no shipping dates, so each order becomes one receipt, dated when you ordered. A discount on a one-item order counts against that item; on a bigger order the file doesn't say which item it was for, so it's shown as the order's own discount line. The recipient's name and address in the file are never read. An order already imported from one kind of file isn't added again from the other. Returned orders are imported like any other (the refund arrives as its own credit from your bank).

## Shop Local

Shop Local looks for stores near you that sell the things you buy — the products on your receipts and Amazon orders — so you can buy them from local businesses. It's off until you turn it on in **Settings › Shop Local**.

1. **Turn it on and set your shopping area:** type your town and state (or ZIP) and click **Find**; OpenStreetMap names the place, and only its rough location (to about a kilometre) is kept. Pick how far to look (25 miles by default), how much more a local store may charge and still be suggested (10% by default), whether to show close alternatives and national chains.
2. **The stores near you** come from OpenStreetMap, free, and are looked up again when you change the area or once a month. **Find stores now** looks them up at once and says how many it found.
3. **Products are looked up** with Claude's web search, which needs an Anthropic API key — Amazon Bedrock can't search the web. Paste one in Settings › Shop Local: it's kept on this computer and saved for lookups only, so the rest of the app keeps using your chosen AI service. Each lookup is billed by Anthropic ($10 per 1,000 searches plus the model's use; a lookup is a few searches). Lookups run in the background every half hour, what you spend most on first, **at most the number you set a month** (30 by default), and a product isn't looked up again for two weeks. **Look up now** runs them at once and says what it did. The page shows how many lookups and searches this month used.
4. **The products come from your receipts and Amazon orders.** Until there are some, Settings › Shop Local says there's nothing to look up yet. A receipt read before the app started keeping products needs **Read again** on the Receipts page (one AI read) before its products can be looked up.

- **What's sent:** the product's name, brand, size and barcode, and your town and state. Never what you paid, when or where you bought it, your receipts, or anything about your accounts. OpenStreetMap gets only the place you typed, or your rough location and the radius.
- **What's kept:** the stores near you, and for each product the store pages that list it, with the title, price and stock wording as the page showed them.
- **Checked on the store's own page:** a search result is never taken as proof. The app reads each store page itself and judges how close it is: **exact** (the barcode is on the page, or the same brand, size and flavour), **strong**, **equivalent** (another size, flavour or brand of the same kind of thing — shown apart), or **possible** (the page couldn't be read, or doesn't show the product). It says **in stock** only when the page does, and counts a price only when the page shows it; a price checked more than two weeks ago is marked stale. It only reads public web pages, follows each site's robots.txt, and sends nothing but the page request.
- **Who owns a store:** a national or regional chain when OpenStreetMap tags it with a chain's brand (a "locally owned" line on a chain store's page doesn't change that); **locally owned** only when the store's own page says so (the app finds the sentence on that page) or you say so; otherwise unknown — never "local" just because nothing says otherwise. Hardware and auto-parts cooperatives (Ace, True Value…) are unknown until the store's page or you say. 

**Plan › Shop Local** shows it all, for the period you pick (this month, the last 90 days, the last 12 months, this year, or dates you choose):

- **The overview:** the spending analyzed (products on your receipts and Amazon orders — store charges without an itemized receipt are counted apart), **potential local spending** (what you already spend that local stores could have — each purchase counted once, however many stores carry it), products available locally, local businesses, what buying locally would have saved or cost for what you actually bought (only where a fresh price on the store's page allows, per pound or per item when the sizes differ), and the **opportunity score** — how much room there is to shop locally, 0 to 100, from six parts you can open (coverage, match confidence, price fit, choice of stores, distance, repeat purchases). It's shown next to how much you already buy locally, which is a different thing.
- **The spending split:** every analyzed dollar in one of three places — bought locally already, has a local alternative, or none found yet — and where it was bought (Amazon, Walmart, Target, other chains, locally owned, unknown); click one to see its products.
- **Your best opportunities:** search, sort (most spent, most saved, closest, most often) and filter; **Stores** shows every store page found for a product, with what the page said about stock and price, when it was checked, and links to the page and a map.
- **Repeat purchases, local businesses near you** (with "Who owns it?" for you to correct), and **month by month**.
- **Your local shopping list:** **Add to list** on any product with a local match. The list is laid out as stops — the fewest stores that carry everything on it (never an extra stop just to spread the money), each item at the cheapest of them — with what the stores' pages show it costs beside what you paid last time, and a map. Mark things **Bought**, or answer **Did you buy it there?** when a charge at that store shows up later; that's what counts as acting on a recommendation (opening a store's page never does).
- **Your say:** **Save** keeps a product at the top, **Not interested** hides it, and **Not the same product** on a store's listing stops it counting anywhere (until you count it again).
- **Coming up — cheaper locally:** something you buy regularly (at least three times, over two months or more) that's due again within a week gets its store pages checked again once — that costs nothing — and is looked up ahead of everything else if it never was (still within the month's limit). When a local store's page shows the same product, same size, for less than you paid last time, it's listed at the top of the page with **Add to list**, and said once in the daily email (Settings › Shop Local › *Mention it in my email alerts*, on unless you untick it). It says in stock only when the store's page does, and names your recurring entry for it when there is one ("Dog food").

Reading the page never looks anything up. In the demo, the stores and matches are made up.

## Subscriptions

The **Reports → Subscriptions** page lists what you pay for on a steady rhythm, from every 2 weeks to yearly, and what each costs a month and a year. Nothing is sent to the AI for this; it's worked out from your history.

- **Price went up:** the first charge at a higher price, on the day the old price was usually charged, is flagged with how much more it costs a year. A one-off purchase from the same store doesn't count: if the old price is charged again afterwards, it was something else, and a charge more than half again the price waits for a second one before it counts.
- **Paying more than once?:** the same service billed twice (two plans at one company, or the same plan on two cards), and several services that do the same job, like three video streaming services. Recognizing "the same job" uses a built-in list of well-known services (streaming, music, cloud storage, AI assistants, gyms, news, and so on).
- **Dismiss** or **These are fine** hides a finding, here and in the email, for good. A new overlap (another service joins) shows again.
- **I cancelled it** moves a subscription to the **Cancelled** list straight away, out of the totals and the overlaps, and takes its next charges off the calendar and the forecast — a repeating entry you saved for it included. Without it, a yearly plan would look like it's still running until well after its renewal date. **Undo** puts it back.
- **Charged after you cancelled:** if a cancelled subscription is charged again after that day, it's back on the list with a warning, and the daily email says so once for that charge, since it usually means the cancellation didn't go through or a refund is owed. **That was expected** keeps it cancelled from that charge on; **I signed up again** puts it back as running. A charge that posts within three days of the day you marked it was most likely made before it (banks post a day or more late), so it doesn't count.
- It follows the account picker. An overlap shows when any of its subscriptions is in view, because paying twice across two cards is what it's for.
- Only streaming, phone, internet, insurance, fitness, entertainment and car charges count, plus well-known services. Grocery totals that happen to repeat aren't subscriptions. Utilities are left out, because budget-billing resets aren't price rises.

## Demo mode

Turn on **⋯ → Demo mode** to switch the whole app to a **made-up household**, for showing it to someone or trying it out without anyone's real money on screen. A banner says you're in the demo; **Back to my data** (or the **Demo on** badge by the logo) switches back.

- **Who they are:** one earner taking home $75,000 a year, paid every other Friday. About $65,000 a year goes on rent, bills, everyday spending and loan payments, and the rest is saved or pays the cards down.
- **Their debts:** three credit cards, a car loan and a student loan.
- **What there is to see:** two years of history ending today, already categorized, so every page works straight away. That includes a subscription that just went up, overlapping streaming services, a budget, and receipts with pictures, all of it invented. Stores are made up apart from brands everyone knows (Amazon, Netflix, Costco, Starbucks…).
- **Kept apart:** the demo lives in its own database. Nothing you do there touches your data, and it starts fresh each day. It has no bank to sync and sends no email; the AI chat and reports work if you've set them up.

Demo mode is part of the address (`http://localhost:5173/?demo`), so a reload keeps it and you can bookmark it.

## Email alerts

Budget Calendar can email you, so you don't have to remember to open it. Once a day (from the hour you pick) it sends **one** email, a bulleted list, and only when something needs a decision:

- **Low balance ahead:** a watched account is heading below your threshold in the next two weeks. Each account is judged on its own — money in savings doesn't hide checking running short.
- **Bills due tomorrow:** includes which card each payment settles.
- **Overdue:** an expected bill or paycheck hasn't shown up.
- **Subscriptions:** one got more expensive, or you're paying for the same service twice (or for several alike). Each is said once; see [Subscriptions](#subscriptions).
- **Cheaper locally:** with [Shop Local](#shop-local) on, something you buy regularly that's due within a week and priced lower at a local store than you paid last time. Said once.
- **Monday summary:** safe to spend, each account's balance today and its low point in the next 30 days, the week's bills, and the debt picture (the same debt-free month Plan → Debt payoff shows). Sent even when all is well.

**Which accounts:** under **Watch these accounts**, tick any of them, checking and savings as well as cards and loans (none ticked means all). Cards and loans get bills due and anything overdue. Low-balance warnings only look at accounts that hold money, because what a card owes isn't a low balance.

**AI check-in (optional):** tick **With an AI check-in** under the Monday summary and the email gets a short "How you're doing" section. It compares last week with the week before, this month so far with the same days last month, last month with the one before, and the year so far with last year once there's a year of history. The app works out every figure; the AI (the model in Settings) only reads the totals and says what they mean. It sees no transactions, account names or numbers. It's written once a week for each version of its prompt (Settings → AI → Prompts), so a test email or a retry that week reuses it, and if it fails the email goes out without it.

A low balance may be mentioned again after a week if it's still coming; everything else is said once. A restart — even in the middle of sending — never sends a second email the same day. If sending fails (say, the network is down at 7:00), it tries again an hour later, three attempts in all that day. Nothing is sent until you turn alerts on in **Settings**.

**On your computer instead (or as well):** the desktop app shows the same alerts as a notification, with no Gmail needed; see [The app on your computer](#the-app-on-your-computer). The checkboxes for what to watch, the hour and the watched accounts apply to both. The Monday summary is email only. Email and notifications each remember what they've said, so turning one on later doesn't repeat or silence the other.

**Send test email** uses what's on the Settings screen right now without saving it, so **Cancel** still discards your changes. **Connect Gmail** leaves the page for Google's sign-in; if you've changed anything, the button reads **Save & connect Gmail** and saves first.

### Setup (about a minute)

1. Open [Google app passwords](https://myaccount.google.com/apppasswords), name it "Budget Calendar", and copy the 16-letter password it shows. (Google only offers this when 2-Step Verification is on.)
2. In **Settings → Email alerts**, type your Gmail address, paste the app password and click **Use this Gmail**. Both are kept in the settings file on your computer, and the password is never shown again.
3. Click **Send test email**. Tick what you want to hear about and **Save**.

Under **Send to**, add each address with **Add** (or Enter), up to ten, and remove one with its ×. Everyone gets the same single email. With nobody added, it goes to the Gmail account that sends it. An address typed but not yet added still counts when you Save or send a test.

No restart is needed. The app password isn't your Google password: it's a separate code for this app, kept in the app's settings file. You can delete it from the same Google page any time, and **Disconnect** in Settings removes it.

### Send-only access instead (optional)

An app password can do more than send; Gmail would also accept it for reading mail. If you'd rather the app could *only* send, it can use Google sign-in with Gmail's send-only permission instead. That takes a Google Cloud project of your own (about 5 minutes); the steps are in [docs/DEVELOPING.md](docs/DEVELOPING.md#email-send-only-access-with-google-sign-in-optional-about-5-minutes).

## Your data

Everything of yours — your settings and keys, the database, backups and the app's log — lives in one folder: `~/Library/Application Support/Budget Calendar` on a Mac, `%APPDATA%\Budget Calendar` on Windows. **Settings → About** shows it, with the app's version.

- **Backups.** **Settings → Your data → Back up now** downloads everything — accounts, history, settings, receipts, chats — as one file; keys and passwords are never in it. **Restore from a backup…** puts one back, after asking: what's there now is saved as a backup first, a backup from an older version is brought up to date, and one from a newer version is refused. The app also backs up on its own every day (keeping the last 7) and before an update changes the database.
- **When something goes wrong.** **Settings → About → Copy diagnostics** copies a short report to paste to whoever is helping you: the version, your system, which services are connected (yes or no), how the last bank sync and daily email went, and the latest problems from the app's log — never keys, account names, amounts or bank text. What it copies is shown, so you can check.
- **Only your computer can reach it.** The app listens on your own computer only, never your network.
- **Coming from the old browser version?** Open it in the same browser you used before: a banner offers to move your accounts, transactions and recurring rules over. The browser copy is left untouched as a backup.

## How the running balance is computed

Each day cell shows two numbers: the **day net** (that day's credits − debits) and the **projected end-of-day balance**.

For an account with starting balance *S* declared accurate as of date *A*:

```
balance(D) = S + f(D) − f(A)      where f(X) = Σ amounts of all events dated ≤ X
```

- Events = actual transactions **plus projected recurring occurrences**.
- Transactions dated on or before *A* are considered already reflected in *S* (so importing history older than the as-of date never double-counts). For days **before** *A*, the same formula back-computes the balance.
- Recurring rules project only **strictly after today** — a posted payday and its rule never both count.
- "All combined" sums the per-account balances; picking one account or several restricts events and starting balances to those.
- From today on, when the balance ends a day below your **low-balance threshold** (Settings, default $100), that day's total renders **red**, but the dip day's entries keep their normal colors. Entries turn red only on days that both *begin and end* below the threshold; deposits are exempt and stay green even then, and the recovery day (when a deposit lifts the balance back above it) renders fully normal. Below zero adds a warning icon. Days that have already passed are not warnings: they keep their ordinary colors however low the balance ran, and only a day that really went below zero keeps its red total and icon. All of this applies only when every account in view holds money: a card's or loan's balance is owed, not low, so with one in view there are no threshold colors or warning icon.

**Entry color coding.** Chips are colored by what they are: **green** deposits (actual or projected), **blue** posted withdrawals (on or before today), **red** upcoming withdrawals, **purple** projected recurring expenses. Recurring projections always keep the dashed border and recurrence icon, and the low-balance danger state above (today and ahead only) overrides all tones with red.


## Recurring transactions

Frequencies: weekly, every 2 weeks (anchored to the start date's weekday), semi-monthly on two chosen days, monthly on day N, monthly on the Nth weekday (1st–4th or last), and every 2, 3, 6 or 12 months on day N (quarterly, twice-yearly and yearly bills). When day N exceeds a month's length, the occurrence falls on the month's **last day** (a day-31 rule hits Feb 28 / Apr 30). Changing or deleting one date always asks **only this one** (stored as an exception — skip or override) or **all of them**; history is never silently rewritten.
