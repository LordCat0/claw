---
title: Installation
slug: /installation
---

Install [Node.js](https://nodejs.org) 24 or newer. Run this command in your terminal on macOS or Linux, or in Command Prompt on Windows.

```bash
curl -fsSL https://claw.lordcat.dev/install.cjs | node
```

The installer downloads the latest Claw release from GitHub and adds the command directory to your PATH. Open a new terminal on macOS or Linux. On Windows, sign out and back in. Run `claw --version` to check the installation.

To uninstall Claw, remove its install directory and the corresponding `packages/cli/bin` entry from your PATH. The install directory is `~/.local/share/claw` on macOS and Linux and `%LOCALAPPDATA%\Claw` on Windows.
