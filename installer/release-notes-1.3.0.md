## Inventory POS 1.3.0

### New in this release
- **Kitchen page**: every sale also becomes a kitchen order that moves **Pending → Processing → Ready for Collection → Partially Collected → Fully Collected**. Kitchen staff mark orders Processing and Ready; the cashier records what the customer collected, fully or item by item. The board refreshes every few seconds and beeps when a new order arrives; each order keeps a history of who did what and when. Can be switched off in Settings.
- **Kitchen Staff role** (sees and processes orders only) and permissions `kitchen.view`, `kitchen.process`, `kitchen.collect`.
- Receipts show an **Order #**; voiding a sale cancels its order (refused once part of it was collected).
- **Voided Sales page** with POS session ID, cashier, reason and who voided each sale (also a PDF/Excel report).

Includes everything from 1.2.0 (price list per POS session, approved by a manager/administrator password), 1.1.4 (Payment screen and receipts in the currency paid), 1.1.3 and 1.1.2 (COPY watermark on reprints, Verify Receipt page), 1.1.1 and 1.1.0 (receipt QR verification, prepaid accounts and change to prepaid, BWP and other currencies, Excel export, Stock Controller role, themes, Windows LAN-access option, Linux AppImage).

### Windows
Download `InventoryPOS-Setup-1.3.0.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.3.0-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.3.0-x86_64.AppImage
./InventoryPOS-1.3.0-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
1ba09370bfaefe2d0fad457a541d5dc7ed46c5fc0f4c9ae27654791f989e6c0c  InventoryPOS-Setup-1.3.0.exe
98462722ab9e7c926a370586871bd4e98de1549fb620720cb5a5256b6502e8ef  InventoryPOS-1.3.0-x86_64.AppImage
```
