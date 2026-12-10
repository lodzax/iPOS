# Inventory & POS

Inventory management system with an integrated Point of Sale for Zimbabwean retail: cash in USD, ZAR, BWP and any currency you add, EcoCash / OneMoney / InnBucks mobile money, 80mm receipts and A4 fiscal tax invoices.

Node.js · Express · SQLite (`better-sqlite3`) · PDFKit · vanilla JS front end (no build step).

## Run it

```bash
npm install
npm start            # http://localhost:3000
```

On first start an `admin` account is created with a **random password printed in the console** (you must change it at first sign-in). Set `ADMIN_PASSWORD` to choose one instead.

> `better-sqlite3` is a native module. If your npm blocks install scripts (npm ≥ 12 does by default) run `npm rebuild better-sqlite3` or approve it with `npm install-scripts approve better-sqlite3`.

Optional demo data (products, customers, suppliers, two weeks of sales and demo logins `admin/admin123`, `manager/manager123`, `cashier/cashier123`):

```bash
npm run seed         # only on an empty database; change the passwords afterwards
npm test             # 90 end-to-end API checks on a throw-away database
```

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Listen address |
| `DATA_DIR` | `./data` | SQLite database and session secret live here — **back this folder up** |
| `JWT_SECRET` | auto-generated in `data/.secret` | Session signing key |
| `ADMIN_PASSWORD` | random, printed once | Initial admin password |
| `TRUST_PROXY` | off | Set to `1` behind nginx/Caddy so secure cookies work over HTTPS |
| `TZ` | system | Timestamps use server local time; set it to `Africa/Harare` |

The Windows installer has an option, ticked by default, that sets `HOST=0.0.0.0` and adds a Windows Firewall rule for the port on Private/Domain networks so other computers can connect. To change it later run `launcher\network-access.ps1 -Mode on` (or `off`) as Administrator.

Run behind an HTTPS reverse proxy in production (session cookies become `Secure` automatically when the request is HTTPS).

## What's in it

- **Dashboard** – today/month sales, profit, stock value, low-stock count, 14-day chart, payment mix, top products.
- **POS** – three product views (**grid**, **list**, **detailed list** with SKU/category/unit/VAT/stock/price), remembered per user on that device, and products in stock always listed first (then alphabetical, across pages); barcode/SKU scan or live product search, category chips, customer lookup/quick-add, discounts ($ or %), hold/recall sales, split tender, change calculation, `F2` search, `F9` charge.
  - Payment methods: **Cash** in USD (the base currency) and in every other active currency — ZAR and BWP are built in, and the administrator can add more under Settings → Currencies, each with its own exchange rate (units per 1 USD); every sale records the rates in force, and change is always given in USD, **EcoCash**, **OneMoney**, **InnBucks**. Mobile-money lines require the payer's number and the transaction reference and cannot exceed the amount due; change is only given from cash (in USD).
  - **Receipts**: 80mm thermal-friendly print view and PDF. **Fiscal tax invoices**: issued once per sale with sequential `FT-` numbers, buyer TIN/VAT, VAT breakdown, verification code and QR; A4 print view and PDF.
- **POS sessions & Z reports** – a cashier must open a session (with a cash float per currency) before selling and closes it by counting the drawer. Every close generates an immutable **Z end-of-day report** (`Z-000001`…): sales, discounts, VAT by rate, payments by method, change given, expected vs counted cash and variances; printable (80mm) and PDF. A session **closes automatically 24 hours after it opened** (checked on every request and once a minute) and still produces a Z report, marked "auto-closed" with cash left uncounted. An interim **X report** can be printed any time while open. Sales in a closed session can no longer be voided. Browse all sessions under **Z Reports**.
- **Product import & price lists** – *Products → Import product list* loads a CSV with `SKU, Product, Category, Unit, Cost Price, Selling Price` (header names are matched flexibly; comma, semicolon or tab separated). A preview shows what will be created/updated/skipped before anything is written. SKUs are matched case-insensitively: new SKUs become products (stock 0), existing ones get their name, category and unit refreshed. The **Category** column creates any missing categories (matched case-insensitively; likely misspellings are flagged). Footer/summary rows, duplicate SKUs and invalid prices are skipped and listed; Excel escape junk such as `_x0002_` is cleaned from names. Each import becomes a named **price list** (*Inventory → Price Lists*). The **default** price list drives product cost and selling prices: making a list the default applies its prices to every product in it, and editing a product's price by hand keeps the default list in step. You choose whether the file's selling prices already include VAT or need VAT added.
- **Inventory** – products (SKU, barcode, cost, VAT-inclusive price, per-product VAT rate, reorder level), categories, stock adjustments (add / remove / set to counted), full stock-movement ledger, purchase orders and goods receiving:
  - **Purchase orders** – draft → ordered → partial → received, with expected delivery date (overdue dates highlighted), PO PDF, a detail view showing ordered/received/outstanding per line and every receipt against it, **close short** for orders that will never be completed, and **Order low-stock items**, which drafts one PO per supplier from products at/below reorder level (net of stock already on order).
  - **Goods receiving** – every receipt creates a numbered **Goods Received Note** (`GRN-000001`) with supplier invoice/delivery-note reference, notes, and a printable PDF with signature lines. Receive partially against a PO (over-receiving is refused), or receive **directly without a PO**. The unit cost actually invoiced can be overridden and becomes the product's current cost. Receipts post `purchase` movements to the stock ledger. The receive dialog has a **Save as draft** button: a draft stores the delivery details without touching stock or the purchase order (it gets a `DRAFT-000001` reference), and can be continued, edited, received or discarded later from the Goods Receiving page or the PO's detail view. A draft only gets its final `GRN-` number when it is received; drafts are excluded from the received-value totals.
- **People** – customers (TIN/VAT, purchase history) and suppliers (products supplied, order history).
- **Reports (PDF)** – stock valuation, low stock/reorder, product list, stock movements, sales, sales by product (with profit), payments/cash-up, purchase orders, goods received, customers, suppliers, categories, users. Date and dimension filters; every table also has its own **PDF** button that exports exactly what is filtered on screen.
- **Every table** has live search, filters, column sorting, page-size selector and pagination, all server-side so it scales to large catalogues.
- **Roles & permissions** – 25 granular permissions (POS, discounts, voids, fiscal invoices, seeing other users' sales/sessions, product/stock/purchase/receiving management, customers, suppliers, reports, dashboard financials). Administrators edit the **Manager** and **Cashier** role permissions on the *Roles & Permissions* page and can **grant or deny individual permissions per user** from the Users page (changes take effect on the user's next request). The defaults reproduce the previous behaviour. Administrators always have everything, and user management, settings and permission management are admin-only and cannot be delegated, so nobody can lock themselves out or escalate privileges. The UI hides what a user cannot do and the API enforces it. Passwords are bcrypt-hashed, sessions are HttpOnly SameSite=Strict cookies, login is rate-limited, CSP is enforced.

## Money & tax rules

- Prices are stored in USD and are VAT-inclusive; VAT per line = `total × rate ÷ (100 + rate)`. Cart discounts are spread pro-rata across lines before VAT is computed. All totals are recalculated on the server — the browser is never trusted.
- Amounts are stored as 2-decimal numbers rounded at each calculation step.
- Set the exchange rate of each currency (Settings → Currencies, administrator only), business TIN/VAT number and fiscal device details under **Settings**. Invoices cannot be issued until a business TIN is set.

## Important limitations

- **Fiscal compliance.** This produces a fiscal-style tax invoice (sequential numbering, TIN/VAT, VAT breakdown, verification code/QR) but it is **not connected to ZIMRA's fiscalisation system (FDMS) or a certified fiscal device**. If your business must fiscalise through ZIMRA, integrate your fiscal device/service at `issueInvoice()` in `src/sales.js` before relying on these invoices legally. For that reason, sales with an issued invoice cannot be voided (issue a credit note through your fiscal system).
- **Mobile money** is recorded manually: the cashier confirms the payment on the customer's phone/SMS and enters the reference. No EcoCash/OneMoney/InnBucks merchant API is called; add that at the payment step if you have merchant credentials.
- No refunds/returns workflow beyond voiding un-invoiced sales; no multi-branch stock.
- SQLite fits a single store/server. Back up `DATA_DIR` regularly (the database runs in WAL mode; copy while the app is stopped or use `sqlite3 inventory.db ".backup file"`).

## Roles and theme

- Roles: **Administrator**, **Manager**, **Cashier** and **Stock Controller** (products, stock adjustments and movements, purchase orders, goods receiving, suppliers and reports — no POS, sales, customers or settings). Every role's permissions are editable on the Roles & Permissions page, and individual users can be given extra or fewer permissions.
- Theme: Settings → Appearance sets three colours (main, background, sidebar) for everyone, with ready-made presets. The default is maroon (`#972828`) and cream.

## Prepaid accounts and Excel export

- **Prepaid accounts** (Customers page): open an account for a customer, take top-ups in cash (any active currency) or mobile money, and view the statement. At the POS, choose the customer and pay with **Prepaid account** (in full or as part of a split payment). The balance can never go below zero, prepaid payments cannot exceed the amount due (no change from prepaid), and voiding a sale returns the money to the balance. Top-ups are taken inside a POS session so the cash appears in the Z report's cash drawer and a "Prepaid top-ups" section; they are not counted as sales. Managers can make manual balance corrections (a ledger entry only, no drawer cash). Permissions: `prepaid.view`, `prepaid.topup`, `prepaid.pay`, `prepaid.adjust`. Reports: *Prepaid Accounts* and *Prepaid Transactions*.
- **Excel export**: every report on the Reports page can be downloaded as `.xlsx` (title block, styled header, numeric cells, totals row, filters applied), alongside PDF. The writer is built in; no extra dependency. The **Sales History**, **Voided Sales**, **POS sessions & Z reports** and **Stock Movements** pages also have an **⬇ Excel** button that exports what the table currently shows (search, filters and sorting, all pages).
- The application version is shown at the bottom of the sidebar.
- **Change in USD and ZAR**: the cash change on the POS receipt and the tax invoice is shown in both US dollars and rand (at the rate recorded for the sale), plus the sale's own currency when it was another one such as BWP. Untick *Show the change in both USD and ZAR* in Settings to go back to a single line.
- **Restaurant/Work Area**: cashiers choose where they are working (VIP, Restaurant A, Restaurant B or Media) when they sign in. It is shown beside their name in the sidebar, saved on every sale they make and printed in bold (*Area*) on the receipt and its reprints, so customers collect their order from the right place. Other roles are not asked. To change the area, sign out and sign in again. The area is also shown on every card and in the details of the **Kitchen** board (and in its *All orders* list, which can be filtered by area), so the kitchen knows which restaurant an order belongs to.

## Linux AppImage

`./installer/build-appimage.sh` builds `installer/dist/InventoryPOS-<version>-x86_64.AppImage` (x86_64 Linux with glibc; Node.js is bundled). Make it executable and run it: it starts the server in the background and opens the browser; the first run shows the one-time administrator login. Data and `config.env` live in `~/.local/share/InventoryPOS`. Options: `--stop`, `--foreground`, `--background`, `--reset-admin-password`. By default it listens on this computer only; set `HOST=0.0.0.0` in `config.env` (and open the port in your firewall) for other computers. The build downloads the AppImage type-2 runtime and records its SHA-256 (set `RUNTIME_SHA256` to pin it). **Upgrading:** just run the new AppImage. If an older version's server is still running, the launcher restarts it as the new version (your data is kept and upgraded automatically); it never replaces a newer version that is already running.

## Receipt verification

Every sales receipt (print and PDF) carries a QR code and a printed code like `3UGK-G3QD-EKJ5`. The code is an HMAC of the receipt number, time, total and business TIN, keyed with the server's secret (`data/.secret` or `JWT_SECRET`), so it cannot be forged or moved to another receipt, and a changed total no longer matches. Scanning the QR opens the public page `/verify/<receipt>/<code>`, which says whether the receipt is genuine (and flags voided sales) and shows only the business, receipt number, date and total. The page is rate-limited. Set **Settings → Public web address** to the address customers can reach (for example `https://pos.example.com`); if it is blank the QR uses the address the receipt was printed from, which only works inside that network. Keep the secret: if it changes, previously issued receipts stop verifying.

## Change to a prepaid account, and customer ID

When a sale leaves change due, the Payment screen offers to **transfer the change to the customer's prepaid account** instead of handing it back. If no customer is chosen it offers **Register customer & open prepaid account** (the National ID / Passport number is required there); if the customer has no account it offers to open one. The change is recorded as a `change` entry in the prepaid ledger, appears on the receipt, is **not** taken out of the cash drawer in the Z report (it is shown as "Change to prepaid"), and is taken back if the sale is voided — unless the customer has already spent it, in which case the void is refused. Customers now have a **National ID / Passport number** field (New/Edit Customer forms, searchable, shown in the list).

## Reprints and receipt lookup

- Anything printed from **Sales History** (the receipt button, the sale detail window, customer sales, the dashboard's recent sales) is a **reprint** with a large **COPY** watermark and a "*** COPY ***" heading, in both the print view and the PDF. The receipt printed at the POS right after a sale is the original and has no watermark.
- **Verify Receipt** (Sales menu, permission `receipts.verify`, given to managers and cashiers): the cashier types the code printed on the receipt and gets the full receipt — header, items, payments, totals, change, the customer, and, if the sale was paid from a prepaid account, the customer account's name. A voided sale shows a VOIDED banner (who, when, why) and its items struck through. The system voids whole sales, not single items, so a voided receipt shows all of its items as voided. This works without internet; the QR code needs a web address the phone can reach, the typed code does not.
- Each sale's code is now stored when the sale is made (older sales were stamped at upgrade), so it never changes if the business TIN is edited later.

## Paying and receipts in a chosen currency

- On the POS **Payment** screen, *Amount due*, *Paid* and *Remaining* are shown in the currency of the payment method you have selected (with the USD value alongside); *Change due* is shown in the currency the sale is being paid in.
- If every payment is in one currency (say BWP), that is the sale's currency: the **receipt** shows item prices, subtotal, discount, VAT, **TOTAL**, and **Change** in that currency, plus the USD total and the exchange rate recorded for the sale. A sale paid in several currencies, by mobile money or from a prepaid account is shown in USD.
- Cash change is handed back in the sale's currency, so the **Z report's cash drawer** takes it out of that currency's expected cash (and lists "Change given" per currency). Sales and reports are still stored and totalled in USD, and the fiscal tax invoice stays in USD.

## Price list per POS session (manager approval)

When opening a POS session the cashier can choose a **price list**. The default list is what product prices already are and needs no approval. Choosing any other list needs a **manager or administrator to approve it by typing their own username and password** (permission `pricelists.approve`, held by managers; administrators always have it). Wrong or missing approvals are refused, and failed attempts are limited to 10 per 15 minutes. The session then sells at that list's prices (products missing from the list keep their normal price): the POS grid, barcode scans and the server-side sale all use it, and the session bar, Z/X report show the list and who approved it. The price list is fixed for the life of the session; close it and open a new one to change.

## Voided Sales

The **Voided Sales** page (Sales menu) lists every voided sale with its **POS session ID** (and the Z number once the session is closed), the **cashier**, customer, items, total, the **reason**, who voided it and when. Search by sale, session, cashier, customer or reason; filter by cashier (managers) and date voided; open **Details** for the full receipt view or print a copy. It is also a report (PDF and Excel). Cashiers see only their own voided sales; users with "view all users' sales" see everyone's.

## Kitchen orders

Every sale also creates a **kitchen order** (switch this off with *Settings → Send every sale to the Kitchen as an order*; only sales made while it is on become orders). The **Kitchen** page (Sales menu) is a board that refreshes every 5 seconds and beeps when a new order arrives:

`Pending` → `Processing` → `Ready for Collection` → `Partially Collected` → `Fully Collected`

- **Kitchen staff** (new role *Kitchen Staff*, permission `kitchen.process`) press *Start processing*, then *Mark ready for collection*.
- **Cashiers** (`kitchen.collect`) press **Fully collected** when the customer has taken everything, or **Partial collection…** to tick the items (and quantities) the customer is taking now; the order becomes **Partially Collected** until the rest is collected, then **Fully Collected**. Orders can be collected only once they are Ready for Collection.
- The receipt shows the **Order #**; each order keeps a history of who did what and when, and *All orders* lists them with filters (also a PDF/Excel report).
- Voiding a sale cancels its order, unless the customer has already collected some of it (then the void is refused).
- Existing sales from before this version have no orders. Kitchen Staff users are taken straight to the Kitchen page when they sign in.

### Order details and putting an order on hold

- Click (or press Enter on) any order card to open its **details**: status, sale, cashier, customer and phone, how it was paid, items with ordered / collected / still to go, prices and total, the full history, and the same action buttons as the card.
- Kitchen staff (`kitchen.process`) can **Pause** a Pending or Processing order; a **reason is required** and shows on the card (in the **On Hold** column) and in the details. A held order cannot move on until **Resume** is pressed, after which it continues from where it was. Pauses and resumes, with who and why, are kept in the order's history; *All orders* can be filtered by On Hold and includes the hold reason.
