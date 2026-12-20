# Herdr Nested (main-cx) layout pack

## Keep two computers in sync

The Herdr home folder itself is the git working tree; `.gitignore` lists what is shared.

```mermaid
flowchart LR
  A[Computer A home] -->|sync.ps1| R[(Private GitHub repo)]
  R -->|sync.ps1| B[Computer B home]
  B -->|sync.ps1| R
```

First time on another computer (Herdr started once, `gh auth login` done):

```powershell
gh repo clone LinCX007/herdr-main-cx $env:TEMP\herdr-sync
pwsh -ExecutionPolicy Bypass -File $env:TEMP\herdr-sync\sync\setup.ps1
```

Every day, before you start and after you change the layout:

```powershell
pwsh -ExecutionPolicy Bypass -File $HOME\.config\herdr-app\sync\sync.ps1
```

- Shared: `layouts/main-cx.json`, every personal mod, `keys.json`, `settings.json`, `AGENTS.local.md`.
- Per computer: zoom, panel sizes and folding, the open panel tab, the space color on the focus border
  (`sync/local.mjs`), the prompt file path (`prompts.local.txt`, set with Browse), spaces,
  tickets (`.scratch/`), sign-ins.
- A new mod is shared automatically. To keep one local, list it in `.gitignore`.
- To publish one of the per-computer layout values as the new shared default:
  `git -c filter.herdrlocal.clean=cat add --renormalize layouts/main-cx.json`, then commit.
- On a conflict, fix the marked file, run `git rebase --continue`, then `sync.ps1` again.

## Install

Prefer the git setup above. Without git (no later sync):

1. Install Herdr on the target computer and start it once.
2. Copy this repository there and run `install.cmd` in its folder:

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
- Zoom, light/dark, font weight, sounds and the layout's options are copied into `settings.json`
  (`-KeepMySettings` keeps yours). Right-panel visibility, sizes and tab are applied when it switches.
- Issues panel: a group (with its icon) shows only when the folder has a ticket in it. Needs Node.js.
- Not included: spaces and their colors, tabs, tickets (`.scratch\`), sign-ins, and Herdr's own mods.
- Recovery: `ctrl-alt-shift-escape` returns to the default layout.
