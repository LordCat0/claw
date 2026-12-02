---
title: Enums
slug: /language/enums
---

Enums are a way for you to group constant values together and access them from one interface.
```claw
enum CrabType {
  KingCrab = "king crab",
  BlueCrab = "blue crab",
  SnowCrab = "snow crab"
}

print(CrabType.KingCrab); // prints "king crab"
```

Enum values are compiled to static values at compile-time. The script above compiles to:
```scratch
when @greenflag clicked
delete all of [console v]
add [king crab] to [console v]
```

<br />
Enums cannot be treated like objects or structs, they will (hopefully) throw compiler errors.
```claw
CrabType[myVariable]; // NO!
```