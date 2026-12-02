---
title: Modules
slug: /language/modules
---

To keep your Claw project organized, scripts can import and export almost anything to other scripts. For example:
```claw
// In main.claw
function myFunc() {
  // ...
}

export myFunc;

// In other.claw:
import { myFunc } from 'main.claw';
myFunc(); // You can use it now
```

You can also import directly from installed claw packages (See [Using Packages](/docs/packages)):
```claw
import { square } from 'math-plus'; // This is a made up package

print(square(2));
```