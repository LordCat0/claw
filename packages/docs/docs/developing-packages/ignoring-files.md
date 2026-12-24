---
title: Ignoring files
slug: /developing-packages/ignoring-files
---

Everything in your package's folder gets published, except for `claw_modules`, `node_modules`, and anything that starts with a `.`.

To leave out other files, add them to a `.clawignore` file:
```
# Tests aren't needed to use the package
tests
*.sb3
```