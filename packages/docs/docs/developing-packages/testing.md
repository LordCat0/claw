---
title: Testing
slug: /developing-packages/testing
---

You can write tests for your package. Make a `tests` folder, then add a file that ends in `.test.claw`:
```claw
// In tests/add.test.claw
import { assert } from 'claw:test';
import { add } from '../index.claw';

assert('adds two numbers', add(1, 2) == 3);
```

To run your tests:
```bash
claw test
```
