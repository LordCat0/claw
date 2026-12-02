---
title: Structs
slug: /language/structs
---

Structs let you group different properties together on a single variable.
```claw
struct Player {
  x: number, // Types are optional here, they can be ommitted.
  y: number
}

// The "Player" type annotation is required here.
var myPlayer: Player = { x: 10, y: 50 };

print(myPlayer.x); // prints "10"
```

You may notice how the variable containing the struct needs to have the type annotation for it. That is required so that the compiler can make the optimizations it needs to. That means you can't do:
```claw
struct Whatever {
  ok
}

var myVariable = { ok: 1 }; // Not allowed
```