## Inventory POS 1.3.1

### New in this release
- **Kitchen order details**: click an order on the Kitchen board to see everything about it (status, sale, cashier, customer, payment, items with ordered / collected / still to go, prices, total and history) and act on it from there.
- **Pause an order**: kitchen staff can put a Pending or Processing order on hold with a required reason. It shows in an *On Hold* column, cannot move on until resumed, and pauses and resumes are recorded in the order's history.

Includes everything from 1.3.0 (Kitchen page and Kitchen Staff role, Voided Sales page), 1.2.0 (price list per POS session with manager approval) and earlier releases (currency-aware payments and receipts, receipt verification and COPY watermark, prepaid accounts, BWP and other currencies, Excel export, themes, Linux AppImage).

### Windows
Download `InventoryPOS-Setup-1.3.1.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.3.1-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.3.1-x86_64.AppImage
./InventoryPOS-1.3.1-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
fe9755c5002df4bc47ea6669cb056a608877e5642bb7428a41f579be11aaa8ca  InventoryPOS-Setup-1.3.1.exe
e765140d72f1a71348f52e5043fe09525ba8bf87dc0e211ed7694d620cf4d74c  InventoryPOS-1.3.1-x86_64.AppImage
```
