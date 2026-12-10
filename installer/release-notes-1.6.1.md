## Inventory POS 1.6.1

### New in this release
- **Linux upgrades are automatic**: if an older version's server is still running, starting the new AppImage now restarts it as the new version (your data is kept and upgraded automatically). A newer version that is already running is never replaced. The first time, stop the old version yourself with its `--stop` option, because only this and later AppImages know how to do it.

No changes to the Windows application itself; this release only updates the Linux launcher. Includes everything from 1.6.0 (work area on the Kitchen board; change shown in USD and ZAR on receipts and tax invoices), 1.5.0 (Restaurant/Work Area at sign-in, app version in the sidebar, Excel export on four more tables) and earlier releases.

### Windows
Download `InventoryPOS-Setup-1.6.1.exe` and run it (64-bit Windows 10 / Server 2016 or later). Installing over an older version keeps your data in `C:\ProgramData\InventoryPOS`. The installer is not code-signed, so SmartScreen shows a warning: choose *More info → Run anyway*.

### Linux
Download `InventoryPOS-1.6.1-x86_64.AppImage`, then:
```
chmod +x InventoryPOS-1.6.1-x86_64.AppImage
./InventoryPOS-1.6.1-x86_64.AppImage
```
It starts the bundled server in the background and opens your browser; the first run shows the one-time administrator login. Data lives in `~/.local/share/InventoryPOS`. Use `--stop` to stop it; when upgrading, stop the old version first, otherwise it keeps running. Needs x86_64 Linux with glibc (and FUSE 2, or run with `--appimage-extract-and-run`).

Both builds listen on this computer only by default; see the README to let other computers connect. The fiscal tax invoice is **not connected to ZIMRA's fiscalisation system**, and mobile-money payments are recorded manually.

### Verify the downloads (SHA-256)
```
af4421dd650066c325dfd1688f1d6732bc8661673e26534e3da49b56152c8b29  InventoryPOS-Setup-1.6.1.exe
201780dc6ecdb85af49e6b9ec3d1285f8a4cf0b832a92bbd8cc029fb97a40f87  InventoryPOS-1.6.1-x86_64.AppImage
```
