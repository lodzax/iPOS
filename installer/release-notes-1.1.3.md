## Inventory POS 1.1.3

### Fixed
- **COPY watermark now prints**: it is drawn as a solid black outline (it was a pale grey fill that thermal receipt printers dropped). The QR code on a copy stays clear of the watermark.

Includes everything from 1.1.2 (COPY watermark on Sales History reprints, Verify Receipt page), 1.1.1 (receipt QR verification, change to prepaid account, National ID / Passport on customers) and 1.1.0 (BWP and other currencies, prepaid accounts, Excel export, Stock Controller role, theme colours, Windows LAN-access option, Linux AppImage).

### Windows
Download `InventoryPOS-Setup-1.1.3.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.1.3-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.1.3-x86_64.AppImage
./InventoryPOS-1.1.3-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
96543446bd735cbbcfb0e854462e2e1d09fc5d017208368f09529c2f6bf07a0d  InventoryPOS-Setup-1.1.3.exe
24b7a74505a5c2498f7d741276ac2871da162324cc934a3bd870abe0e401e0b4  InventoryPOS-1.1.3-x86_64.AppImage
```
