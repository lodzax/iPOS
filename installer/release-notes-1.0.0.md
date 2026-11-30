## Inventory POS 1.0.0 — Windows installer

Inventory management and Point of Sale for retail: USD and ZAR cash, EcoCash, OneMoney and InnBucks, receipts and fiscal tax invoices, POS sessions with Z end-of-day reports, purchase orders and goods receiving (with drafts), CSV product import with price lists, and role-based permissions.

### Install
1. Download `InventoryPOS-Setup-1.0.0.exe` below and run it (administrator rights are requested).
2. Open **Inventory POS** from the Start Menu. The first launch shows the one-time administrator login; you are asked to choose your own password straight away.
3. Your data is kept in `C:\ProgramData\InventoryPOS`, so installing a newer version over this one keeps everything.

### Requirements
- 64-bit Windows 10 / Windows Server 2016 or later. Node.js is bundled; nothing else needs installing.

### Good to know
- The installer is **not code-signed**, so Windows SmartScreen shows a warning. Choose *More info → Run anyway*.
- By default the app is reachable from that computer only (port 3000). To let other computers connect, edit `C:\ProgramData\InventoryPOS\config.env` (`HOST=0.0.0.0`) and allow the port in Windows Firewall.
- The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system or a certified fiscal device**, and mobile-money payments are recorded manually (no merchant API). See the README for details.

> This is the original first release, kept for reference. The latest version is 1.1.4.

### Verify the download
SHA-256: `5a14b83d200083b9b10bcf7aa4dd065450ea68249942b3b4fe7f90867a42381b`
