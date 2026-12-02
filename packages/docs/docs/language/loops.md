---
title: Loops
slug: /language/loops
---

Claw has a few types of loops you can use within scripts.

## Repeat loops
Repeats a part of code multiple times
```claw
repeat (10) {
  // ...
}
```

## While loops
Repeats a part of code while the condition is true.
```claw
while (project.isLoud()) {
  // ...
}
```

## Iteration loops
Loop using a custom initializer, condition, and update.
```claw
list scores = [10, 20, 30];
for (var i = 0; i < scores.length; i++) {
  if (i == 0) {
    continue; // Skips over first item
  }
  if (i == 1) {
    break; // Stops loop at second item
  }

  print(scores[i]);
}
```