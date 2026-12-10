## Inventory POS 1.6.0

### New in this release
- **Work area on the Kitchen board**: every order shows the Restaurant/Work Area (VIP, Restaurant A, Restaurant B or Media) of the cashier who took it, on the board card, in the order details and in the *All orders* list (with an Area filter and in the PDF/Excel export), so the kitchen knows which restaurant an order belongs to.
- **Change in USD and ZAR**: the cash change on the POS receipt and on the fiscal tax invoice is now shown in both US dollars and rand, at the rate recorded for the sale (plus the sale's own currency when it was another one, such as BWP). On by default; untick it under *Settings* to go back to a single line.

Includes everything from 1.5.0 (cashiers choose a Restaurant/Work Area at sign-in, printed in bold on receipts; app version in the sidebar; Excel export on Sales History, Voided Sales, Z Reports and Stock Movements), 1.3.x (Kitchen page, order details and pausing, Voided Sales) and earlier releases (price list per POS session, currency-aware payments and receipts, receipt verification, prepaid accounts, BWP and other currencies, themes, Linux AppImage).

### Windows
Download `InventoryPOS-Setup-1.6.0.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.6.0-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.6.0-x86_64.AppImage
./InventoryPOS-1.6.0-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it; when upgrading, stop the old version first, otherwise it keeps running. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
144ba42244abeb257fc535c33e8cf958b7e8b9ccb5a901fd26907c1db31a147f  InventoryPOS-Setup-1.6.0.exe
6aa6b9e379d0fdabd6c04ffa4fd75cf79161e47bf7bf364740d1979d95e2c588  InventoryPOS-1.6.0-x86_64.AppImage
```
