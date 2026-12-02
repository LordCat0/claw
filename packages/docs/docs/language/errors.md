---
title: Errors
slug: /language/errors
---

Claw has an error handling system that you can utilize within your projects.

```claw
try {
  throw "test error";
} catch (e) { // The "(e)" part is not required, only if you need the actual error message
  print(e); // prints "test error"
}
```

If an error is not caught, it will be pushed to the console and the project will be stopped. (Future configuration setting?)