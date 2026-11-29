## Inventory POS 1.1.0

### New
- **Currencies**: Botswana Pula (BWP) built in; the administrator can add any currency and set every exchange rate in Settings. Each sale records the rates in force.
- **Prepaid customer accounts**: open an account, take top-ups (cash in any currency or mobile money), pay with the balance at the POS, statements and reports.
- **Excel export**: every report on the Reports page downloads as `.xlsx` as well as PDF.
- **Stock Controller role** and **theme colours** (maroon and cream by default, set by the administrator).
- **Windows installer**: optional LAN access (sets the listen address and adds a Windows Firewall rule).
- **Linux AppImage** (new).

### Windows
Download `InventoryPOS-Setup-1.1.0.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.1.0-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.1.0-x86_64.AppImage
./InventoryPOS-1.1.0-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
437187f52158a30cce4dce7a25b05fb568f8e768988a80b66d0d474ca6619a6e  InventoryPOS-Setup-1.1.0.exe
c87678a5ae3a1ff08704c8d201da5aad1b6d453fda95460c796c0c9763bfd322  InventoryPOS-1.1.0-x86_64.AppImage
```
