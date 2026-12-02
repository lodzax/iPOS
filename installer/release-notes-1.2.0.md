## Inventory POS 1.2.0

### New in this release
- **Price list per POS session**: when opening a session the cashier can choose a price list. The default list needs no approval; any other list must be **approved by a manager or administrator entering their own username and password** (new permission `pricelists.approve`, held by managers by default). The session then sells at that list's prices, and the session bar and X/Z reports show the list and who approved it.

Includes everything from 1.1.4 (Payment screen and receipts in the currency paid, change handed back and accounted per currency), 1.1.3 (COPY watermark that prints on thermal printers), 1.1.2 (COPY watermark on Sales History reprints, Verify Receipt page), 1.1.1 (receipt QR verification, change to prepaid account, National ID / Passport on customers) and 1.1.0 (BWP and other currencies, prepaid accounts, Excel export, Stock Controller role, theme colours, Windows LAN-access option, Linux AppImage).

### Windows
Download `InventoryPOS-Setup-1.2.0.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.2.0-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.2.0-x86_64.AppImage
./InventoryPOS-1.2.0-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
c205e96f2ff6d524efd084b35d7138c77cc36afb25487868737e35609ae1bf1e  InventoryPOS-Setup-1.2.0.exe
ade70c4bc4b18dc0fd5f4373cc0c526f59debc644d9ea27f155fbec8b7be4e28  InventoryPOS-1.2.0-x86_64.AppImage
```
