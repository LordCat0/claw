---
title: Variables
slug: /language/variables
---

To define a variable inside of a Claw script, you can use the `var` keyword:

```claw
var hello = 1;
```

## Lists

To define a list inside of a Claw script, you can use the `list` keyword:

```claw
list NameOfYourList = ["item1", "item2", "item3", "..."];
```

There can be any amount of items in the list.

### Iterating over a list

Use `forEach` to run a function for each item. The callback can take up to three
arguments, in order, for the value, its zero-based index and the source list.

```claw
list scores = [10, 20, 30];
scores.forEach(function(value, index) {
  print("Score " + index + " = " + value);
});
```

The loop uses the initial length. Items appended by the callback do not extend the
loop. If the list shrinks, the loop skips indices that no longer exist.

## Constants

If you want a variable or list with a constant value (making it so it can't be changed) then you can add `const` keyword:

```claw
const var hey = 100;
const list nameHere = [6, 7];
```
