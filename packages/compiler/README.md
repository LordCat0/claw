# Claw compiler

Run these commands from the compiler package. Node 26 can run the TypeScript
sources directly.

```sh
npm run typecheck
npm test
npm run build
```

The VM tests and profiler share an optional Scratch VM installation.

```sh
npm run profile:install
npm run test:runtime
npm run profile
```

The profiler loads each project once, warms up the VM, then reports the median
of 11 green flag runs. It steps the VM directly to avoid charging a whole screen
refresh to a short script. The byte count measures uncompressed project JSON.
Compiler time and archive loading are outside the timed region.

## Where to make changes

- `tokenizer.ts` and `ast.ts` turn source into a syntax tree. The editor also
  uses their token positions and parser hooks. `sourceOf(node)` provides the
  location and names. Each type checker keeps its own annotations, accessible
  through `facts(node)`.
- `modules.ts` resolves dependencies. `check/` handles type declarations and
  compatibility. `type-checker.ts` checks statements and expressions and records
  facts for code generation.
- `compiler.ts` builds targets and packages assets. Each target gets a fresh
  generator.
- `emit/` translates checked syntax into Scratch blocks. The optimizer
  simplifies procedure arguments, preloads read-only list data and removes
  unreachable blocks.
- `blocks/categories/` and `blocks/extensions/` define the block bindings
  directly. `blocks/index.ts` collects them for the compiler. List methods live
  in `blocks/categories/lists.ts`. Longer loops are written in Claw in
  `internal/lists.claw` and compiled on demand.

## Calls and evaluation order

Each event script gets its own procedure instances so a yielding handler can
keep its locals while another handler runs. Parameters use Scratch arguments.
Locals and results use ordinary variables. When a recursive call can overwrite
locals, an extra custom block keeps those values in its arguments and restores
them on return.

A Scratch reporter runs when its parent reads it. When lowering an expression,
generate the next operand in a child scope. If that scope emits commands, save
earlier mutable operands before linking the commands. This is what makes
expressions like `f(x, x++)` and `fib(n - 1) + fib(n - 2)` work.
