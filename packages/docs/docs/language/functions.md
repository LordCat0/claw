---
title: Functions
slug: /language/functions
---

Functions let you re-use parts of code across your project. Here's an example of one:
```claw
function myFunc(text) {
  print(text);
}

myFunc("Hello world");
```

Functions can also return values.
```claw
function myFunc() {
  return 10;
}
print(myFunc()); // Prints 10
```

To mark a function as "run without screen refresh", replace the `function` keyword with `function*`.
```claw
function* test() {
  // Code in here will run without screen refresh.
}
```

In some cases, functions can be used inline as expressions. A common example of this is the `project.whenBroadcastReceived` function. It has a function in its second argument that will be run when the broadcast is received.
```claw
project.whenBroadcastReceived("myBroadcast", function() {
  print("Broadcast received!");
});

project.broadcast("myBroadcast");
```