## Inventory POS 1.5.0

### New in this release
- **Restaurant/Work Area at sign-in**: cashiers choose **VIP, Restaurant A, Restaurant B or Media** on the login page. The area appears next to their name in the sidebar, is saved on every sale they make and is printed in **bold** on the receipt (and on reprints), so a customer who ordered in one restaurant collects from the right one. Other roles are not asked. To change area, sign out and sign in again; cashiers already signed in when you upgrade are asked to sign in again before their next sale.
- **Application version** shown at the bottom of the sidebar.
- **Excel export** buttons on Sales History, Voided Sales, POS sessions & Z reports and Stock Movements.

Includes everything from 1.3.1 (kitchen order details, pause and resume), 1.3.0 (Kitchen page and Kitchen Staff role, Voided Sales page) and earlier releases (price list per POS session, currency-aware payments and receipts, receipt verification, prepaid accounts, BWP and other currencies, themes, Linux AppImage).

### Windows
Download `InventoryPOS-Setup-1.5.0.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.5.0-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.5.0-x86_64.AppImage
./InventoryPOS-1.5.0-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it; when upgrading, stop the old version first, otherwise it keeps running. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
8aff3f1d7a30649f01acd61f769b4a1715d6ab902e49c317da818e977a210281  InventoryPOS-Setup-1.5.0.exe
a00cfe6f5520a152aa32017a57799d17339f7fea5df46f6cf5a299b4131ca716  InventoryPOS-1.5.0-x86_64.AppImage
```
