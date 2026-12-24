---
title: Dependencies
slug: /developing-packages/dependencies
---

If your package uses other packages, `claw install` will save their exact version. It's better to allow newer versions by adding a `^`:
```json
"dependencies": {
  "sample-math": "^1.0.0"
}
```

This allows any version from `1.0.0` up to (but not including) `2.0.0`. Without it, two packages that need different versions of `sample-math` can't be installed together.

Run `claw install` after changing this.
