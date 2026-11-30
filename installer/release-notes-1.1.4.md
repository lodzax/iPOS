## Inventory POS 1.1.4

### New in this release
- **Payment screen in the selected currency**: *Amount due*, *Paid* and *Remaining* follow the payment method you choose (USD value alongside); *Change due* shows in the currency the sale is being paid in.
- **Receipts in the currency paid**: when a sale is paid in one currency (for example BWP), the receipt shows item prices, subtotal, VAT, total and change in that currency, plus the USD total and the exchange rate used. Sales paid in several currencies, by mobile money or from a prepaid account stay in USD. The fiscal tax invoice stays in USD.
- **Change is handed back in the payment currency**, and the Z report's cash drawer accounts for it per currency ("Change given" is listed per currency).

Includes everything from 1.1.3 (COPY watermark that prints on thermal printers), 1.1.2 (COPY watermark on Sales History reprints, Verify Receipt page), 1.1.1 (receipt QR verification, change to prepaid account, National ID / Passport on customers) and 1.1.0 (BWP and other currencies, prepaid accounts, Excel export, Stock Controller role, theme colours, Windows LAN-access option, Linux AppImage).

### Windows
Download `InventoryPOS-Setup-1.1.4.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.1.4-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.1.4-x86_64.AppImage
./InventoryPOS-1.1.4-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
73e7f372fc0a3afa45bc4bff6fd3f2c9378c185802dde216e35febed99d38d09  InventoryPOS-Setup-1.1.4.exe
e14218409586bf58af0e86478d367cae0028463513039c9884ac4f79540c3d63  InventoryPOS-1.1.4-x86_64.AppImage
```
