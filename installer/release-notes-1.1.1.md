## Inventory POS 1.1.1

Includes everything in 1.1.0 (BWP and other currencies with administrator-set rates, prepaid customer accounts, Excel export, Stock Controller role, theme colours, Windows LAN-access option, Linux AppImage) **plus**:

- **Receipt verification**: every sales receipt now carries a QR code and a printed code. Scanning opens a public page confirming the receipt is genuine (and flagging voided sales). Set **Settings → Public web address** so the QR works from outside your shop network.
- **Change to prepaid account**: on the POS Payment screen, change due can be transferred to the customer's prepaid account. An unregistered customer can be registered and given a prepaid account on the spot.
- **National ID / Passport number** on customers (New and Edit Customer forms, searchable).

The 1.1.0 downloads were built before these changes; use 1.1.1.

### Windows
Download `InventoryPOS-Setup-1.1.1.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.1.1-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.1.1-x86_64.AppImage
./InventoryPOS-1.1.1-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
990c29707f6e7702b7afb8239054f994a5d7f29fb4b9b20e31aba6a03ead050d  InventoryPOS-Setup-1.1.1.exe
8685bf4c1ee650fb1501716fe6acd24b850cf75cae4e8ef5fc66511cbaac3d0c  InventoryPOS-1.1.1-x86_64.AppImage
```
