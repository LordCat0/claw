---
title: Versioning
slug: /developing-packages/versioning
---

Packages should use [Semantic Versioning](https://semver.org/).

When making a new release, bump the version. (Ex: change the "version" field from `1.0.0` to `1.0.1`).

Which number you bump depends on what you changed:

| Change | Example | Version |
| --- | --- | --- |
| Bug fixes | Fixing a wrong result | `1.0.0` to `1.0.1` |
| New features | Exporting a new function | `1.0.0` to `1.1.0` |
| Breaking changes | Renaming or removing an exported function | `1.0.0` to `2.0.0` |

:::warning
Don't put a "v" before the version, `v1.0.0` will not work.
:::

## Pre-releases

If you want people to try a version before it's ready, add a tag to the end of it. (Ex: `1.1.0-beta.1`).

People won't get it by default if your package has a stable version, they have to specify it:
```bash
claw install my-package@1.1.0-beta.1
```
