import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Compiler from '../src/compiler.ts';
import { format } from '../src/index.ts';

const fixtures = fileURLToPath(new URL('../profiling/fixtures/', import.meta.url));
const internal = ['lists', 'math'].map(name =>
  fileURLToPath(new URL(`../src/internal/${name}.claw`, import.meta.url))
);

const messy = `// hello there
type Scalar=number|string;
struct Point{x:number,y:number}
enum Crab {
King="king", // the boss
    Blue
}


var p:Point={x:1,y:2};var q = - p.x;
function* move(a:Scalar,b:number[])->Scalar
{
  if(a>b){return a?b:-1;}
  else
  {
    /* nested
       block */
    while(!a&&b){a++;b-=1;}
  }
  switch(a){case 1:case 2:print('x');break;default:print(1);}
  for(var i=0;i<10;i++){continue;}
  try{throw "e";}catch(e){print(e);}
  project.whenTimerExceeds(1,function(){
  sprite.goToBack();   // trailing
  });
  var long = a +
  b;
  return a - -2;
}
`;

const tidy = `// hello there
type Scalar = number | string;
struct Point { x: number, y: number }
enum Crab {
  King = "king", // the boss
  Blue
}

var p: Point = { x: 1, y: 2 };
var q = -p.x;
function* move(a: Scalar, b: number[]) -> Scalar {
  if (a > b) {
    return a ? b : -1;
  } else {
    /* nested
       block */
    while (!a && b) {
      a++;
      b -= 1;
    }
  }
  switch (a) {
    case 1:
    case 2:
      print('x');
      break;
    default:
      print(1);
  }
  for (var i = 0; i < 10; i++) {
    continue;
  }
  try {
    throw "e";
  } catch (e) {
    print(e);
  }
  project.whenTimerExceeds(1, function() {
    sprite.goToBack(); // trailing
  });
  var long = a +
    b;
  return a - -2;
}
`;

async function sources () {
  const names = (await readdir(fixtures)).filter(name => name.endsWith('.claw'));
  const files = names.map(name => join(fixtures, name)).concat(internal);

  return Promise.all(files.map(async file => ({
    file,
    source: await readFile(file, 'utf8')
  })));
}

function scramble (source: string) {
  return source.replace(/^[ \t]+/gm, '').replace(/\n/g, '\n\n');
}

async function compileText (directory: string, name: string, source: string) {
  const script = join(directory, name);
  await writeFile(script, source);

  const compiler = new Compiler();
  await compiler.compile({
    Cat: {
      script
    }
  });

  return JSON.stringify(compiler.toJSON());
}

test('tidies messy code into the house style', () => {
  assert.equal(format(messy), tidy);
});

test('formatting twice changes nothing more', async () => {
  for (const { file, source } of [...await sources(), { file: 'messy', source: messy }]) {
    const once = format(scramble(source));
    assert.equal(format(once), once, file);
  }
});

test('repo fixtures are already formatted', async () => {
  for (const { file, source } of await sources()) {
    assert.equal(format(source), source, file);
  }
});

test('comments survive in every spot', () => {
  const source = '/* top */ var a = 1; // after\n' +
    'foo(/* inside */ 1, 2);\n' +
    'if (a) { // opening\n' +
    '  // alone\n' +
    '}\n' +
    '// the end\n';
  const result = format(source);

  for (const comment of ['/* top */', '// after', '/* inside */', '// opening', '// alone', '// the end']) {
    assert.ok(result.includes(comment), `lost ${comment}`);
  }
  assert.equal(result, '/* top */ var a = 1; // after\n' +
    'foo(/* inside */ 1, 2);\n' +
    'if (a) { // opening\n' +
    '  // alone\n' +
    '}\n' +
    '// the end\n');
});

test('never glues tokens into new ones', () => {
  assert.equal(format('var a = b - - c;'), 'var a = b - -c;\n');
  assert.equal(format('var a = - - c;'), 'var a = - -c;\n');
  assert.equal(format('var a = i++ - 1;'), 'var a = i++ - 1;\n');
});

test('spaces arrow functions without mixing them up with types', () => {
  assert.equal(
    format(
      'list a=b.map((v)->v<2);const var f:(n:number)->number=n->n*n;' +
        'type M=(n:number)->()->number;' +
        'function g(cb:()->string)->()->string{return cb;}'
    ),
    'list a = b.map((v) -> v < 2);\n' +
      'const var f: (n: number) -> number = n -> n * n;\n' +
      'type M = (n: number) -> () -> number;\n' +
      'function g(cb: () -> string) -> () -> string {\n  return cb;\n}\n'
  );
});

test('gives arrow bodies the same layout as functions', () => {
  const cases = [
    [
      'a.forEach(x->{print(x);});',
      'a.forEach(x -> {\n  print(x);\n});\n'
    ],
    [
      'const var f=(n:number)->{if(n>1){print(n);}};f(2);',
      'const var f = (n: number) -> {\n  if (n > 1) {\n    print(n);\n  }\n};\nf(2);\n'
    ],
    [
      'run(()->{},x->/* hi */{print(x);});',
      'run(() -> {}, x -> /* hi */ {\n  print(x);\n});\n'
    ],
    [
      'const var p=n->{x:n,y:n*2};const var q=x->{x};',
      'const var p = n -> { x: n, y: n * 2 };\nconst var q = x -> { x };\n'
    ]
  ];

  for (const [source, expected] of cases) {
    assert.equal(format(source), expected);
    assert.equal(format(expected), expected);
  }
});

test('leaves the inside of template strings alone', () => {
  assert.equal(
    format('print(`a  ${ x+1 }`+`b`);'),
    'print(`a  ${ x+1 }` + `b`);\n'
  );
});

test('formats renamed imports', () => {
  assert.equal(
    format('import {a  as b,c} from "x";import type{D as E}from"x";export{f  as g,h};'),
    'import { a as b, c } from "x";\nimport type { D as E } from "x";\nexport { f as g, h };\n'
  );
  assert.equal(
    format('import{type  A,type B  as C,type}from"x";'),
    'import { type A, type B as C, type } from "x";\n'
  );
});

test('formats types from other files', () => {
  const tidy = 'var a: stuff.Point = { x: 1 };\nlist b: stuff.Point[] = [];\n' +
    'function f(c: stuff.Side | number) -> stuff.Side {\n  return c;\n}\n';

  assert.equal(
    format('var a:stuff.Point={x:1};list b:stuff.Point[]=[];' +
      'function f(c:stuff.Side|number)->stuff.Side{return c;}').replace(/\n+/g, '\n'),
    tidy
  );
});

test('formats exported functions and variables', () => {
  const tidy = 'export function* f(a: number) -> number {\n  return a;\n}\n' +
    'export const var x: number = 1;\nexport list y = [1, 2];\n';

  assert.equal(
    format('export function*f(a:number)->number{return a;}export const var x:number=1;export list y=[1,2];'),
    tidy
  );
  assert.equal(format(tidy), tidy);
});

test('formats several variables in one declaration', () => {
  const tidy = 'var a: number = 1, b = -2, c: string;\n' +
    'var f = () -> {\n  return 1;\n}, g = 2;\n' +
    'var long = 1,\n  longer = 2;\n' +
    'for (var i = 0, n = 3; i < n; i++) {\n  print(i);\n}\n';

  assert.equal(
    format(
      'var a:number=1,b=-2,c:string;var f=()->{return 1;},g=2;var long=1,\nlonger=2;' +
      'for(var i=0,n=3;i<n;i++){print(i);}'
    ),
    tidy
  );
  assert.equal(format(tidy), tidy);
});

test('keeps line endings, blank lines and empty files tidy', () => {
  assert.equal(format(''), '');
  assert.equal(format('var a = 1;\r\n\r\n\r\n\r\nvar b = 2;   \r\n'), 'var a = 1;\n\nvar b = 2;\n');
  assert.equal(format('function f() {\n\n  print(1);\n\n}\n'), 'function f() {\n  print(1);\n}\n');
});

test('refuses code that does not parse', () => {
  assert.throws(() => format('var a = ;'), /Unexpected/);
});

test('formatted fixtures compile to the same project', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-format-'));

  try {
    const names = (await readdir(fixtures)).filter(name => name.endsWith('.claw'));

    for (const name of names) {
      const source = await readFile(join(fixtures, name), 'utf8');
      const before = await compileText(directory, name, source);
      const after = await compileText(directory, name, format(scramble(source)));
      assert.equal(after, before, name);
    }
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});
