---
title: Introduction
slug: /developing-packages
---

This section of the docs will be focused on development and publishing of packages for the Claw Registry.

To create a package, first run this in an empty directory:
```bash
claw init --package
```

The name of the directory will be the name of your package. It can only have lowercase letters, numbers, `-` and `_`.

The folder should now have two files in it:
- `claw.json`: The configuration file of the package, has the name, version, etc.
- `index.claw`: The entry point for your package. You can change it in the claw.json file.

## Writing your package

Anything you export from `index.claw` can be imported by other people (See [Modules](/docs/language/modules)). For example:
```claw
function add(a: number, b: number) -> number {
  return a + b;
}

export add;
```

Next, [try it out](/docs/developing-packages/trying-it-out) in a project.
