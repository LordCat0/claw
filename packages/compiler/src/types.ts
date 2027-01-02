import type Blocks from './emit/blocks.ts';
import type Scope from './emit/scope.ts';
import type { StructType, ValueType } from './type-checker.ts';

// tokens

export const TokenType = {
  NUMBER: 'NUMBER',
  STRING: 'STRING',
  TEMPLATE: 'TEMPLATE',
  IDENTIFIER: 'IDENTIFIER',
  KEYWORD: 'KEYWORD',
  LPAREN: 'LPAREN',
  RPAREN: 'RPAREN',
  LBRACE: 'LBRACE',
  RBRACE: 'RBRACE',
  LBRACKET: 'LBRACKET',
  RBRACKET: 'RBRACKET',
  SEMICOLON: 'SEMICOLON',
  COMMA: 'COMMA',
  DOT: 'DOT',
  QUESTION: 'QUESTION',
  COLON: 'COLON',
  OPERATOR: 'OPERATOR',
  EQUALS: 'EQUALS',
  COMPARISON: 'COMPARISON',
  NOT: 'NOT',
  EOF: 'EOF'
} as const;
export type TokenType = (typeof TokenType)[keyof typeof TokenType];

export const Keyword = {
  if: 'if',
  else: 'else',
  switch: 'switch',
  case: 'case',
  default: 'default',
  while: 'while',
  for: 'for',
  repeat: 'repeat',
  break: 'break',
  continue: 'continue',
  function: 'function',
  'function*': 'function*',
  return: 'return',
  try: 'try',
  catch: 'catch',
  throw: 'throw',
  const: 'const',
  cloud: 'cloud',
  var: 'var',
  list: 'list',
  struct: 'struct',
  enum: 'enum',
  readonly: 'readonly',
  true: 'true',
  false: 'false',
  import: 'import',
  export: 'export',
  type: 'type',
  as: 'as'
} as const;
export type Keyword = (typeof Keyword)[keyof typeof Keyword];

// these do nothing yet, we're just calling dibs on them for later
export const reserved: string[] = [
  'async',
  'await',
  'class',
  'do',
  'extends',
  'finally',
  'in',
  'new',
  'null',
  'static',
  'super',
  'this',
  'until',
  'yield'
];

export interface Token {
  type: TokenType;
  value: string | number | null;
  line: number;
  col: number;
  template?: TemplateParts;
}

export interface TemplateParts {
  quasis: string[];
  expressions: Token[][];
}

// abstract syntax tree

export const NodeType = {
  Program: 'Program',
  Block: 'Block',
  Assignment: 'Assignment',
  ExpressionStatement: 'ExpressionStatement',
  VarDeclaration: 'VarDeclaration',
  IfStatement: 'IfStatement',
  SwitchStatement: 'SwitchStatement',
  WhileStatement: 'WhileStatement',
  RepeatStatement: 'RepeatStatement',
  ForStatement: 'ForStatement',
  ForOfStatement: 'ForOfStatement',
  BreakStatement: 'BreakStatement',
  ContinueStatement: 'ContinueStatement',
  FunctionDeclaration: 'FunctionDeclaration',
  FunctionExpression: 'FunctionExpression',
  ReturnStatement: 'ReturnStatement',
  TryStatement: 'TryStatement',
  ThrowStatement: 'ThrowStatement',
  ImportStatement: 'ImportStatement',
  ExportStatement: 'ExportStatement',
  TypeDeclaration: 'TypeDeclaration',
  StructDeclaration: 'StructDeclaration',
  EnumDeclaration: 'EnumDeclaration',
  BinaryExpression: 'BinaryExpression',
  ConditionalExpression: 'ConditionalExpression',
  UnaryExpression: 'UnaryExpression',
  CallExpression: 'CallExpression',
  MemberExpression: 'MemberExpression',
  IndexExpression: 'IndexExpression',
  ArrayExpression: 'ArrayExpression',
  StructLiteral: 'StructLiteral',
  UpdateExpression: 'UpdateExpression',
  NumberLiteral: 'NumberLiteral',
  StringLiteral: 'StringLiteral',
  TemplateLiteral: 'TemplateLiteral',
  BooleanLiteral: 'BooleanLiteral',
  Identifier: 'Identifier'
} as const;
export type NodeType = (typeof NodeType)[keyof typeof NodeType];

export type Statement =
  | Block
  | Assignment
  | ExpressionStatement
  | VarDeclaration
  | IfStatement
  | SwitchStatement
  | WhileStatement
  | RepeatStatement
  | ForStatement
  | ForOfStatement
  | BreakStatement
  | ContinueStatement
  | FunctionDeclaration
  | ReturnStatement
  | TryStatement
  | ThrowStatement
  | ImportStatement
  | ExportStatement
  | TypeDeclaration
  | StructDeclaration
  | EnumDeclaration;

export type TypeSyntax =
  | {
      kind: 'reference';
      name: string;
      args: TypeSyntax[];
    }
  | {
      kind: 'literal';
      value: string | number | boolean;
    }
  | {
      kind: 'array';
      element: TypeSyntax;
    }
  | {
      kind: 'union';
      members: TypeSyntax[];
    }
  | {
      kind: 'function';
      params: {
        name: string;
        annotation: TypeSyntax;
        optional?: boolean;
      }[];
      result: TypeSyntax;
    };

export interface TypeDeclaration {
  type: typeof NodeType.TypeDeclaration;
  name: string;
  annotation: TypeSyntax;
  exported?: boolean;
}

export interface StructDeclaration {
  type: typeof NodeType.StructDeclaration;
  name: string;
  properties: {
    name: string;
    annotation?: TypeSyntax;
    readonly?: boolean;
  }[];
  exported?: boolean;
}

export interface EnumDeclaration {
  type: typeof NodeType.EnumDeclaration;
  name: string;
  members: {
    name: string;
    value: Literal['value'];
  }[];
  exported?: boolean;
}

export type Expression =
  | BinaryExpression
  | ConditionalExpression
  | UnaryExpression
  | FunctionExpression
  | CallExpression
  | MemberExpression
  | IndexExpression
  | ArrayExpression
  | StructLiteral
  | UpdateExpression
  | TemplateLiteral
  | Literal
  | Identifier;

export type Literal = NumberLiteral | StringLiteral | BooleanLiteral;

export interface Program {
  type: typeof NodeType.Program;
  body: Statement[];
  // constants that folding pasted in everywhere, so nothing declares them anymore
  inlined?: VarDeclaration[];
}

export interface Block {
  type: typeof NodeType.Block;
  body: Statement[];
}

interface Assignment {
  type: typeof NodeType.Assignment;
  target: Expression;
  value: Expression;
  operator?: string;
}

interface ExpressionStatement {
  type: typeof NodeType.ExpressionStatement;
  expression: Expression;
}

export interface VarDeclaration {
  type: typeof NodeType.VarDeclaration;
  name: string;
  constant: boolean;
  list: boolean;
  cloud?: boolean;
  init: Expression | null;
  annotation?: TypeSyntax;
}

export interface IfStatement {
  type: typeof NodeType.IfStatement;
  test: Expression;
  consequent: Block;
  alternate: IfStatement | Block | null;
}

export interface SwitchStatement {
  type: typeof NodeType.SwitchStatement;
  discriminant: Expression;
  cases: {
    test: Expression | null;
    body: Statement[];
  }[];
}

export interface WhileStatement {
  type: typeof NodeType.WhileStatement;
  test: Expression;
  body: Block;
}

export interface RepeatStatement {
  type: typeof NodeType.RepeatStatement;
  count: Expression;
  body: Block;
}

export interface ForStatement {
  type: typeof NodeType.ForStatement;
  init: Statement[];
  test: Expression;
  update: Statement;
  body: Block;
}

export interface ForOfStatement {
  type: typeof NodeType.ForOfStatement;
  name: string;
  index: string | null;
  constant: boolean;
  list: Expression;
  body: Block;
}

export interface BreakStatement {
  type: typeof NodeType.BreakStatement;
}

export interface ContinueStatement {
  type: typeof NodeType.ContinueStatement;
}

export interface FunctionDeclaration {
  type: typeof NodeType.FunctionDeclaration;
  name: string;
  params: string[];
  paramTypes?: (TypeSyntax | undefined)[];
  defaults?: (Expression | undefined)[];
  // params with a question mark, which are blank when a call leaves them out
  optional?: boolean[];
  returnType?: TypeSyntax;
  warp: boolean;
  body: Block;
}

export interface FunctionExpression {
  type: typeof NodeType.FunctionExpression;
  params: string[];
  paramTypes?: (TypeSyntax | undefined)[];
  defaults?: (Expression | undefined)[];
  // params with a question mark, which are blank when a call leaves them out
  optional?: boolean[];
  returnType?: TypeSyntax;
  warp: boolean;
  // arrows without braces copy the caller's screen refresh instead of picking their own
  arrow?: boolean;
  body: Block;
}

export interface ReturnStatement {
  type: typeof NodeType.ReturnStatement;
  value: Expression | null;
}

export interface TryStatement {
  type: typeof NodeType.TryStatement;
  body: Block;
  parameter: string | null;
  handler: Block;
}

export interface ThrowStatement {
  type: typeof NodeType.ThrowStatement;
  value: Expression;
}

export interface ImportStatement {
  type: typeof NodeType.ImportStatement;
  // what this file calls each import
  names: string[];
  // what other files call them, in the same order, only when `as` renamed something
  outside?: string[];
  source: string;
  defaultImport: boolean;
  // true when every name is just a type, so the other file never runs
  typeOnly?: boolean;
  // which names are just types, in the same order, only when `type` is inside the braces
  types?: boolean[];
}

export interface ExportStatement {
  type: typeof NodeType.ExportStatement;
  names: string[];
  // same deal as in imports
  outside?: string[];
  typeOnly?: boolean;
}

export interface BinaryExpression {
  type: typeof NodeType.BinaryExpression;
  operator: string;
  left: Expression;
  right: Expression;
}

export interface ConditionalExpression {
  type: typeof NodeType.ConditionalExpression;
  test: Expression;
  consequent: Expression;
  alternate: Expression;
}

export interface UnaryExpression {
  type: typeof NodeType.UnaryExpression;
  operator: string;
  value: Expression;
}

export interface CallExpression {
  type: typeof NodeType.CallExpression;
  callee: Expression;
  arguments: Expression[];
}

export interface MemberExpression {
  type: typeof NodeType.MemberExpression;
  object: Expression;
  property: string;
}

export interface IndexExpression {
  type: typeof NodeType.IndexExpression;
  object: Expression;
  index: Expression;
}

export interface ArrayExpression {
  type: typeof NodeType.ArrayExpression;
  elements: Expression[];
}

export interface StructLiteral {
  type: typeof NodeType.StructLiteral;
  properties: {
    name: string;
    value: Expression;
  }[];
}

export interface UpdateExpression {
  type: typeof NodeType.UpdateExpression;
  operator: string;
  argument: Expression;
}

interface NumberLiteral {
  type: typeof NodeType.NumberLiteral;
  value: number;
}

interface StringLiteral {
  type: typeof NodeType.StringLiteral;
  value: string;
}

export interface TemplateLiteral {
  type: typeof NodeType.TemplateLiteral;
  quasis: string[];
  expressions: Expression[];
}

interface BooleanLiteral {
  type: typeof NodeType.BooleanLiteral;
  value: boolean;
}

export interface Identifier {
  type: typeof NodeType.Identifier;
  name: string;
}

// scratch project

type ScratchValue = string | number | boolean | null | ScratchValue[];

export type ScratchInput =
  string | [mode: number, value: ScratchValue, ...shadows: ScratchValue[]];

export interface Mutation {
  tagName: string;
  children: ScratchValue[];
  hasnext?: boolean;
  argumentdefaults?: string;
  argumentids?: string;
  argumentnames?: string;
  proccode?: string;
  return?: string;
  warp?: boolean;
}

export interface ScratchBlock {
  opcode: string;
  next: string | null;
  parent: string | null;
  inputs: Record<string, ScratchInput>;
  fields: Record<string, ScratchValue[]>;
  shadow: boolean;
  topLevel: boolean;
  mutation?: Mutation;
  x?: number;
  y?: number;
}

export interface Sprite {
  isStage: boolean;
  name: string;
  // cloud variables have true at the end
  variables: Record<string, [string, ScratchValue, true?]>;
  lists: Record<string, [string, ScratchValue[]]>;
  broadcasts: Record<string, string>;
  blocks: Record<string, ScratchBlock>;
  comments: Record<string, Comment>;
  currentCostume: number;
  costumes: Costume[];
  sounds: ScratchAsset[];
  volume: number;
  layerOrder: number;
  tempo: number;
  videoTransparency: number;
  videoState: string;
  textToSpeechLanguage: string | null;
}

interface Comment {
  blockId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  text: string;
}

interface ScratchAsset {
  name: string;
  dataFormat: string;
  assetId: string;
  md5ext: string;
}

interface Costume extends ScratchAsset {
  bitmapResolution: number;
  rotationCenterX?: number;
  rotationCenterY?: number;
}

export interface BlockOptions extends Partial<ScratchBlock> {
  opcode: string;
}

export interface SpriteOptions extends Partial<Sprite> {
  name: string;
}

// scope bindings

// numbers here are scratch input tags.
export type FunctionArgument =
  number | 'field' | 'body' | 'variable' | 'list' | 'broadcast';

export interface CallArguments {
  inputs: ScratchInput[];
  fields: ScratchBlock['fields'][string][];
  bodies: string[];
  // lists and functions passed to a claw function, by parameter index
  bound?: BoundArguments;
}

export interface ComputeArguments {
  inputs: ScratchInput[];
  // gets an argument that is safe to compare as a number
  number: (index: number) => ScratchInput;
  scope: Scope;
}

export interface FunctionBinding {
  kind: 'function';
  blockType: 'command' | 'reporter' | 'hat';
  resultType?: 'number' | 'string' | 'boolean' | 'never';
  args: FunctionArgument[];
  // only claw functions have these, in the same order as args
  defaults?: (Expression | undefined)[];
  ignoreExtraArguments?: boolean;
  argumentTypes?: ValueType[][];
  structParams?: (StructType | undefined)[];
  create?: (args: CallArguments, compiler: Blocks) => BlockOptions;
  compute?: (args: ComputeArguments, compiler: Blocks) => ScratchInput;
  procedure?: {
    id: symbol;
    node: FunctionDeclaration | FunctionExpression;
    scope: Scope;
    bound?: BoundArguments;
    // copies of this function made for different lists and functions
    variants?: Record<string, FunctionBinding>;
    // functions used as defaults, so every call shares the same one
    callbacks?: Record<number, FunctionBinding>;
    // the list a call hands back, or true when the caller picks which list gets filled
    handsBack?: ListBinding | boolean;
    // overrides the star on the function, if set
    warp?: boolean;
    // separate cache slot for an arrow called from warp code
    warpId?: symbol;
  };
}

export interface VariableBinding {
  kind: 'variable';
  storage?: [string, string];
  // id of the scratch list holding this value, for list items
  list?: string;
  parameter?: string;
  inline?: ScratchInput;
  constant?: boolean;
  get?: FunctionBinding | [1, [10, string]];
  // values that never change
  value?: number;
  set?: FunctionBinding;
  // writes that need more than one setter block, like list items
  store?: (value: ScratchInput, scope: Scope) => string;
  // saves whatever the binding points at before later blocks can move it
  pin?: (scope: Scope) => void;
}

export interface ObjectBinding {
  kind: 'object';
  members: Bindings;
  struct?: {
    type: StructType;
    fields: VariableBinding[];
    constant: boolean;
  };
}

export interface ListBinding {
  kind: 'list';
  field: [string, string];
  constant: boolean;
  // const lists can't change their items either, unlike list params
  frozen?: boolean;
  // lists of structs keep one scratch list per field, so field is just the first one
  struct?: {
    type: StructType;
    fields: ListBinding[];
  };
}

// arguments that are known while compiling, so they never need a block
export type BoundArguments = Record<number, ListBinding | FunctionBinding>;

export function isList (value: unknown): value is ListBinding {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Binding).kind === 'list'
  );
}

export type Binding =
  VariableBinding | FunctionBinding | ObjectBinding | ListBinding;
export type Bindings = Record<string, Binding>;

export interface Adapter {
  label: string;
  cloudLimit: number;
  procedureReturn?: {
    opcode: string;
    create: (value: ScratchInput) => BlockOptions;
    reporter: (call: BlockOptions) => BlockOptions;
  };
}

// compiler output

export interface ProjectMeta {
  agent: string;
  semver: string;
  vm: string;
}

export interface ZipOutputs {
  base64: string;
  string: string;
  text: string;
  binarystring: string;
  array: number[];
  uint8array: Uint8Array;
  arraybuffer: ArrayBuffer;
  blob: Blob;
  nodebuffer: Buffer;
}

export interface Monitor {
  id: string;
  mode: string;
  opcode: string;
  params: Record<string, string>;
  spriteName: string | null;
  value?: ScratchValue | ScratchValue[];
  visible: boolean;
  width: number;
  height: number;
  x: number;
  y: number;
  sliderMin?: number;
  sliderMax?: number;
  isDiscrete?: boolean;
}
