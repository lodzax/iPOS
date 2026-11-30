## Inventory POS 1.1.2

### New in this release
- **COPY watermark**: every receipt printed from Sales History (print view and PDF) carries a COPY watermark. The receipt printed at the POS right after a sale stays the original.
- **Verify Receipt page** (Sales menu): the cashier types the code printed on a receipt and gets its full details, including whether it was voided (who, when, why, items struck through) and, for prepaid payments, the customer account name. Works without internet.
- Receipt codes are now stored when a sale is made, so they never change if the business TIN is edited later.

Includes everything from 1.1.1 (receipt QR verification, change to prepaid account, National ID / Passport on customers) and 1.1.0 (BWP and other currencies, prepaid accounts, Excel export, Stock Controller role, theme colours, Windows LAN-access option, Linux AppImage).

### Windows
Download `InventoryPOS-Setup-1.1.2.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.1.2-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.1.2-x86_64.AppImage
./InventoryPOS-1.1.2-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
c2043379622eb098eb9a5cd0dbe327dd8149b307a74c37fc3d715b0c7fcebfca  InventoryPOS-Setup-1.1.2.exe
ae5a5b63d2a8f54a944cefd32e7c18f097b5bc27a2270f5ec1acfea6b2e49d58  InventoryPOS-1.1.2-x86_64.AppImage
```
