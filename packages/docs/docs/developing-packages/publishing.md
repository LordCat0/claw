---
title: Publishing
slug: /developing-packages/publishing
---

Now that you have your first package ready, let's publish it!

Before you publish, check these things:
- Make sure you have a Claw account, you can make one [here](https://claw.lordcat.dev).
- Bump the version if needed, you cannot publish a package with the same version.
- Make sure nobody else is using the name. Only the owner of a package can publish new versions of it.
- Add a `README.md` file that explains how to use your package, it will be shown on the package's page.
- If your package has local dependencies (Ex: `../my-package`), change them to real versions.
- Leave out any files that people don't need (See [Ignoring files](/docs/developing-packages/ignoring-files)).
- Make sure the package has less than 100 files and is smaller than 5 MB (compressed).

If you haven't logged in yet, run this and finish the login in your browser:
```bash
claw login
```

When you're ready to publish, run:
```bash
claw publish
```

:::warning
You can't unpublish or replace a version after it's published. If you made a mistake, publish a new version.
:::

Your package should now be on https://claw.lordcat.dev, and anyone can install it:
```bash
claw install my-package
```
