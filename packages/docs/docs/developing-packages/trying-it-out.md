---
title: Trying it out
slug: /developing-packages/trying-it-out
---

Packages can't be built on their own, so you need a project to try it in. If your project is next to your package, run this in the project:
```bash
claw install my-package@../my-package
```

You can now import it like any other package:
```claw
import { add } from 'my-package';

print(add(1, 2));
```

Changes to your package will be used the next time you build the project, you don't need to install it again.
