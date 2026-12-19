---
title: Types
slug: /language/types
---

You can optionally add type annotations to your Claw scripts to make them more type-safe. There's different types of type annotations (Pun intended).

## Variables with types
```claw
// The variable can now only hold a string
var myVariable: string = '';
```

## Functions with types
You can put type annotations on the function's arguments, as well as its output.
```claw
function myFunc(arg1: string, arg2: number) -> string {
  return "Hi";
}
```
A function can also be used as a type like: `(arg1: string) -> number`.

## Custom types
Use the `type` keyword to define custom types, like a variable of sorts.
```claw
type cool = string | number;
var myVariable: cool = 'hi';
```