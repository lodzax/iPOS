## Inventory POS 1.4.0

### New in this release
- **Version on the sidebar**: the running version is shown under *Sign out*, so you can tell which build you are using.
- **Excel export** buttons on **Sales History**, **Voided Sales**, **POS sessions & Z reports** and **Stock Movements**. The workbook contains every matching record, with the current search, filters and sorting applied.

Includes everything from 1.3.1 (kitchen order details, pause and resume), 1.3.0 (Kitchen page and Kitchen Staff role, Voided Sales page) and earlier releases (price list per POS session, currency-aware payments and receipts, receipt verification, prepaid accounts, BWP and other currencies, themes, Linux AppImage).

### Windows
Download `InventoryPOS-Setup-1.4.0.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.4.0-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.4.0-x86_64.AppImage
./InventoryPOS-1.4.0-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it; when upgrading, stop the old version first, otherwise it keeps running. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
56411944e764f3a6d224f9d0ad4622b7851bd8fbef22080858e2141c0a9b5f45  InventoryPOS-Setup-1.4.0.exe
830114efe5459b9e89fbb0993d62ca976eb00bb4398a56008c5578bd83703d99  InventoryPOS-1.4.0-x86_64.AppImage
```
