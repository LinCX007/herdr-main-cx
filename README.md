# Herdr Nested (main-cx) layout pack

## Install

1. Install Herdr on the target computer and start it once.
2. Download `herdr-main-cx-install.cmd` from the latest GitHub Release and double-click it.
   From a clone or the zip instead: run `install.cmd` in the repository folder:

```bat
install.cmd
install.cmd -Yes
```

`-Yes` skips the prompts. Other flags: `-NoTerminal`, `-NoSwitch`, `-Target <home>`.
The log is `install.log`.

```mermaid
flowchart LR
  A[herdr-main-cx-install.cmd] --> B[install.ps1]
  B --> C[Back up same-named files]
  C --> D[Copy mods and layout]
  D --> E[Merge keys and layout options]
  E --> F[Create 'git' terminal]
  F --> G[herdr-app check, then switch]
```

## Requirements

Herdr 0.1.21 or newer, `git`, `sh` (Git for Windows `usr\bin` on PATH), Node.js 22+ (Issues panel),
`gh` signed in (GitHub Issues and PR status).

## Behaviour

- Overwritten files are copied to `<home>\.backup\<time>\` first.
- A key you already bound is never replaced; the log lists each one as `KEPT YOUR KEY`.
- Only the layout's options are added to `settings.json`. Zoom, appearance and fonts stay yours.
- Panel widths are not carried over (`layouts\.state` is left alone).
- Not included: spaces, tabs, tickets (`.scratch\`), sign-ins, and Herdr's own mods.
- Recovery: `ctrl-alt-shift-escape` returns to the default layout.
