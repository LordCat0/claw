---
title: Configuration
slug: /developing-packages/configuration
---

These are the fields you can use in `claw.json`:

| Field | Required | Description |
| --- | --- | --- |
| `name` | Yes | The name of your package. |
| `version` | Yes | The current version (See [Versioning](/docs/developing-packages/versioning)). |
| `type` | Yes | Must be `"package"`. |
| `main` | Yes | The entry point for your package. |
| `description` | No | A short description of your package. |
| `author` | No | Who made the package. |
| `license` | No | The license of your package. (Ex: `"MIT"`) |
| `repository` | No | A link to the source code. |
| `homepage` | No | A link to the package's website. |
| `keywords` | No | A list of words that describe your package. |
| `scripts` | No | Commands you can run with `claw run <script>`. |
| `dependencies` | No | Other packages that your package uses (See [Dependencies](/docs/developing-packages/dependencies)). |
