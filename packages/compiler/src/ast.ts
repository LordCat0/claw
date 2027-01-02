import {
  Keyword,
  NodeType,
  TokenType,
  reserved,
  type Block,
  type EnumDeclaration,
  type Expression,
  type FunctionExpression,
  type IfStatement,
  type Literal,
  type MemberExpression,
  type Program,
  type Statement,
  type SwitchStatement,
  type TemplateLiteral,
  type Token,
  type TypeSyntax
} from './types.ts';
import ClawSyntaxError from './util/syntax-error.ts';

const precedence: Record<string, number> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '>': 4,
  '<=': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6
};

const variables = ['const', 'cloud', 'var', 'list'];
const exportable = ['function', 'function*', ...variables];

interface SourceInfo<T extends Token> {
  id: symbol;
  location?: T;
  names?: T[];
  // what other files call them, only when `as` renamed something
  outside?: T[];
}

// keep source notes out of json, spreads, and tree walks.
const source = Symbol('source');

/**
 * gets or creates source notes without adding them to the visible tree.
 * @template T - token type stored in the notes.
 * @param node - syntax node or token to annotate.
 * @returns the node's source notes.
 */
export function sourceOf<T extends Token = Token> (node: object): SourceInfo<T> {
  if (!Object.hasOwn(node, source)) {
    Object.defineProperty(node, source, {
      value: {
        id: Symbol()
      }
    });
  }

  return (node as {
    [source]: SourceInfo<T>;
  })[source];
}

/**
 * tells the braces of an arrow body apart from a struct, like `p -> { x: p.y }`.
 * @param tokens - the opening brace and the two tokens after it.
 * @returns whether the brace opens a block of statements.
 */
export function opensBlock ([brace, first, second]: Token[]) {
  if (brace?.type !== TokenType.LBRACE) {
    return false;
  }

  // no statement starts with a name and then one of these
  const field =
    second?.type === TokenType.COLON ||
    (first?.type === TokenType.IDENTIFIER &&
      (second?.type === TokenType.COMMA || second?.type === TokenType.RBRACE));

  return !field;
}

export default class ASTBuilder {
  tokens: Token[] = [];
  pos = 0;
  typeTokens: Token[] = [];
  // what the end marker closes, for error messages
  private region = 'file';

  /**
   * parses the token stream into a complete program.
   * @param tokens - tokens ending with an end marker.
   * @returns the parsed program.
   * @throws {Error} when the tokens contain invalid syntax.
   */
  build (tokens: Token[]): Program {
    this.tokens = tokens;
    this.pos = 0;
    this.typeTokens = [];

    const body: Statement[] = [];

    while (!this.isAtEnd()) {
      body.push(...this.exportedValue() ?? this.parseStatements());
    }

    return {
      type: NodeType.Program,
      body
    };
  }

  /**
   * reads an exported function, variable, or list as declarations followed by their export.
   * @returns all the statements, or undefined when something else comes next.
   */
  private exportedValue (): Statement[] | undefined {
    const next = this.tokens[this.pos + 1];

    if (
      !this.at(TokenType.KEYWORD, 'export') ||
      next.type !== TokenType.KEYWORD ||
      !exportable.includes(String(next.value))
    ) {
      return;
    }

    const start = this.advance();
    const declarations = this.parseStatements();
    const names = declarations.flatMap(node => sourceOf(node).names ?? []);
    const statement = this.named({
      type: NodeType.ExportStatement,
      names: names.map(token => String(token.value))
    }, ...names);

    return [...declarations, this.locate(statement, start)];
  }

  current () {
    return this.tokens[this.pos];
  }

  advance () {
    return this.tokens[this.pos++];
  }

  isAtEnd () {
    return this.current().type === TokenType.EOF;
  }

  private at (type: TokenType, value?: string) {
    const token = this.current();

    return token.type === type && (value === undefined || token.value === value);
  }

  private take (type: TokenType, value?: string) {
    if (this.at(type, value)) {
      return this.advance();
    }
  }

  private fail (message: string, token = this.current()): never {
    // the usual message would be pretty confusing for a word that does nothing yet
    this.rejectReserved(token);

    throw new ClawSyntaxError(message, token);
  }

  /**
   * complains about words that are being saved for later.
   * @param token - token that is about to be used as a name or statement.
   * @returns {void}
   * @throws {Error} when the token is a reserved word.
   */
  private rejectReserved (token: Token) {
    if (token.type === TokenType.KEYWORD && reserved.includes(String(token.value))) {
      throw new ClawSyntaxError(`'${token.value}' is reserved for future use`, token);
    }
  }

  /**
   * consumes a matching token or reports what was expected at that position.
   * @param type - required token kind.
   * @param [value] - required token text, if any.
   * @returns the consumed token.
   * @throws {Error} when the current token does not match.
   */
  expect (type: TokenType, value?: string) {
    const token = this.current();

    if (!this.at(type, value)) {
      const expected = value === undefined ? type : `${type} '${value}'`;
      const found = this.isAtEnd()
        ? `before the end of the ${this.region}`
        : `but got ${token.type} '${token.value}'`;
      this.fail(`Expected ${expected} ${found}`);
    }

    return this.advance();
  }

  private locate<U extends object> (node: U, token: Token): U {
    sourceOf(node).location ??= token;

    return node;
  }

  private named<U extends object> (node: U, ...names: Token[]): U {
    sourceOf(node).names = names;

    return node;
  }

  /**
   * reads comma-separated items and consumes the closing token.
   * @template U - item returned by the parser.
   * @param close - token that ends the list.
   * @param parse - reads one item.
   * @returns the parsed items.
   */
  private items<U> (close: TokenType, parse: () => U) {
    const result: U[] = [];

    while (!this.at(close)) {
      result.push(parse());

      if (!this.take(TokenType.COMMA)) {
        break;
      }
    }

    this.expect(close);

    return result;
  }

  private identifier () {
    return this.expect(TokenType.IDENTIFIER) as Token & { value: string };
  }

  private property () {
    return this.take(TokenType.KEYWORD) || this.identifier();
  }

  /**
   * reads the statements between a pair of braces.
   * @returns the parsed block.
   */
  parseBlock (): Block {
    this.expect(TokenType.LBRACE);

    const body: Statement[] = [];

    while (!this.take(TokenType.RBRACE)) {
      body.push(...this.parseStatements());
    }

    return {
      type: NodeType.Block,
      body
    };
  }

  /**
   * reads one statement and records its starting token.
   * @returns the statement, or one declaration per variable for `var a = 1, b = 2`.
   */
  parseStatements (): Statement[] {
    const start = this.current();

    if (start.type === TokenType.KEYWORD && variables.includes(String(start.value))) {
      return this.variableDeclarations();
    }

    return [this.locate(this.statement(start), start)];
  }

  /**
   * chooses a statement parser, treating type as a keyword only in declarations.
   * @param start - first token of the statement.
   * @returns the parsed statement.
   */
  private statement (start: Token): Statement {
    if (this.at(TokenType.LBRACE)) {
      return this.parseBlock();
    }

    if (
      this.at(TokenType.IDENTIFIER, 'type') &&
      this.tokens[this.pos + 1].type === TokenType.IDENTIFIER
    ) {
      return this.declaration(false);
    }

    if (this.at(TokenType.KEYWORD)) {
      return this.keywordStatement(start);
    }

    return this.expressionStatement();
  }

  /**
   * reads a declaration or control statement from its opening keyword.
   * @param start - keyword that opens the statement.
   * @returns the parsed statement.
   */
  private keywordStatement (start: Token): Statement {
    switch (start.value) {
      case 'struct':
      case 'enum':
        return this.declaration(false);

      case 'export':
      case 'import':
        return this.moduleStatement();

      case 'if':
        return this.parseIf();

      case 'switch':
        return this.parseSwitch();

      case 'for':
        return this.parseFor();

      case 'try':
        return this.parseTry();

      case 'while':
        this.advance();

        return {
          type: NodeType.WhileStatement,
          test: this.group(),
          body: this.parseBlock()
        };

      case 'repeat':
        this.advance();

        return {
          type: NodeType.RepeatStatement,
          count: this.group(),
          body: this.parseBlock()
        };

      case 'break':
      case 'continue': {
        const stop = this.advance().value === 'break';
        this.expect(TokenType.SEMICOLON);

        return {
          type: stop ? NodeType.BreakStatement : NodeType.ContinueStatement
        };
      }

      case 'function':
      case 'function*': {
        this.advance();
        const name = this.identifier();

        return this.named({
          ...this.functionBody(start),
          type: NodeType.FunctionDeclaration,
          name: name.value
        }, name);
      }

      case 'return': {
        this.advance();
        const value = this.at(TokenType.SEMICOLON) ? null : this.parseExpression();
        this.expect(TokenType.SEMICOLON);

        return {
          type: NodeType.ReturnStatement,
          value
        };
      }

      case 'throw': {
        this.advance();

        if (this.current().line !== start.line) {
          this.fail("Unexpected line break after 'throw'", start);
        }

        const value = this.parseExpression();
        this.expect(TokenType.SEMICOLON);

        return {
          type: NodeType.ThrowStatement,
          value
        };
      }

      default:
        return this.expressionStatement();
    }
  }

  /**
   * reads variables or lists with their optional types and values, split by commas.
   * @returns one declaration per name, so nobody else has to care about the commas.
   */
  private variableDeclarations (): Statement[] {
    const start = this.current();
    const cloud = !!this.take(TokenType.KEYWORD, 'cloud');
    // the cloud only takes plain variables
    const constant = !cloud && !!this.take(TokenType.KEYWORD, 'const');
    const list = !cloud && !!this.take(TokenType.KEYWORD, 'list');

    if (!list) {
      this.expect(TokenType.KEYWORD, 'var');
    }

    const declarations: Statement[] = [];

    do {
      const name = this.identifier();
      const annotation = this.annotation();
      const init = this.take(TokenType.EQUALS) ? this.parseExpression() : null;
      const declaration = this.named<Statement>({
        type: NodeType.VarDeclaration,
        name: name.value,
        constant,
        list,
        init,
        ...(cloud && {
          cloud
        }),
        ...(annotation && {
          annotation
        })
      }, name);

      // the first one owns the keyword, the rest start at their own name
      declarations.push(
        this.locate(declaration, declarations.length ? name : start)
      );
    } while (this.take(TokenType.COMMA));

    this.expect(TokenType.SEMICOLON);

    return declarations;
  }

  /**
   * reads a for loop, including its initializer, test, and update.
   * @returns the loop and its header expressions.
   */
  private parseFor (): Statement {
    this.advance();
    this.expect(TokenType.LPAREN);

    if (this.forOfAhead()) {
      return this.parseForOf();
    }

    const init = this.parseStatements();
    const test = this.parseExpression();
    this.expect(TokenType.SEMICOLON);

    const update = this.simpleStatement();
    this.expect(TokenType.RPAREN);

    return {
      type: NodeType.ForStatement,
      init,
      test,
      update,
      body: this.parseBlock()
    };
  }

  /**
   * peeks past `const var name, index` to see whether an `of` comes next.
   * @returns whether the loop header is a for...of header.
   */
  private forOfAhead () {
    let pos = this.pos;
    const is = (type: TokenType, value?: string) => {
      const token = this.tokens[pos];

      return token?.type === type && (value === undefined || token.value === value);
    };

    if (is(TokenType.KEYWORD, 'const')) {
      pos++;
    }

    if (!is(TokenType.KEYWORD, 'var')) {
      return false;
    }

    pos++;

    if (!is(TokenType.IDENTIFIER)) {
      return false;
    }

    pos++;

    if (is(TokenType.COMMA)) {
      pos += 2;
    }

    return is(TokenType.IDENTIFIER, 'of');
  }

  /**
   * reads the rest of a for...of loop after its opening paren.
   * @returns the loop with its item name, optional index name, and list.
   */
  private parseForOf (): Statement {
    const constant = !!this.take(TokenType.KEYWORD, 'const');
    this.expect(TokenType.KEYWORD, 'var');

    const name = this.identifier();
    const index = this.take(TokenType.COMMA) && this.identifier();
    this.expect(TokenType.IDENTIFIER, 'of');

    const list = this.parseExpression();
    this.expect(TokenType.RPAREN);

    return this.named({
      type: NodeType.ForOfStatement,
      name: name.value,
      index: index ? index.value : null,
      constant,
      list,
      body: this.parseBlock()
    }, ...(index ? [name, index] : [name]));
  }

  /**
   * reads a try block and a catch handler with an optional error name.
   * @returns the try statement and its handler.
   */
  private parseTry (): Statement {
    this.advance();
    const body = this.parseBlock();
    this.expect(TokenType.KEYWORD, 'catch');

    const param = this.take(TokenType.LPAREN) && this.identifier();

    if (param) {
      this.expect(TokenType.RPAREN);
    }

    return this.named({
      type: NodeType.TryStatement,
      body,
      parameter: param?.value ?? null,
      handler: this.parseBlock()
    }, ...(param ? [param] : []));
  }

  private expressionStatement (): Statement {
    const statement = this.simpleStatement();
    this.expect(TokenType.SEMICOLON);

    return statement;
  }

  /**
   * reads an expression or assignment without consuming a semicolon.
   * @returns an assignment or expression statement.
   */
  private simpleStatement (): Statement {
    const expression = this.parseExpression();
    const { type, value } = this.current();
    const compound = type === TokenType.OPERATOR && String(value).endsWith('=');

    if (type !== TokenType.EQUALS && !compound) {
      return {
        type: NodeType.ExpressionStatement,
        expression
      };
    }

    this.advance();

    return {
      type: NodeType.Assignment,
      target: expression,
      value: this.parseExpression(),
      operator: compound ? String(value)[0] : undefined
    };
  }

  /**
   * reads an if branch and any following else or else-if branch.
   * @returns the if statement and its branches.
   */
  parseIf (): IfStatement {
    this.expect(TokenType.KEYWORD, 'if');

    const test = this.group();
    const consequent = this.parseBlock();
    let alternate: IfStatement['alternate'] = null;

    if (this.take(TokenType.KEYWORD, 'else')) {
      alternate = this.at(TokenType.KEYWORD, 'if')
        ? this.parseIf()
        : this.parseBlock();
    }

    return {
      type: NodeType.IfStatement,
      test,
      consequent,
      alternate
    };
  }

  /**
   * groups statements under case labels and allows one default label.
   * @returns the switch and its case bodies.
   */
  private parseSwitch (): SwitchStatement {
    this.advance();

    const discriminant = this.group();
    this.expect(TokenType.LBRACE);

    const cases: SwitchStatement['cases'] = [];

    while (!this.take(TokenType.RBRACE)) {
      const label = this.take(TokenType.KEYWORD, 'default');

      if (label && cases.some(clause => !clause.test)) {
        this.fail("Unexpected 'default'", label);
      }

      if (!label) {
        this.expect(TokenType.KEYWORD, 'case');
      }

      const test = label ? null : this.parseExpression();
      this.expect(TokenType.COLON);

      const body: Statement[] = [];

      while (
        !this.at(TokenType.RBRACE) &&
        !this.at(TokenType.KEYWORD, 'case') &&
        !this.at(TokenType.KEYWORD, 'default')
      ) {
        body.push(...this.parseStatements());
      }

      cases.push({
        test,
        body
      });
    }

    return {
      type: NodeType.SwitchStatement,
      discriminant,
      cases
    };
  }

  /**
   * reads parameters, optional types, and a function body.
   * @param start - function keyword, including its optional star.
   * @returns the function expression with its parameters and body.
   */
  private functionBody (start: Token): FunctionExpression {
    this.expect(TokenType.LPAREN);

    const parameters = this.parameters();
    const returnType = this.take(TokenType.OPERATOR, '->') ? this.parseType() : undefined;

    return this.functionExpression(
      parameters,
      start.value === 'function*',
      this.parseBlock(),
      returnType
    );
  }

  /**
   * reads parameters with optional types and defaults up to the closing paren.
   * @returns the parameter tokens, their types, and what to do when they are left out.
   */
  private parameters () {
    const paramTypes: FunctionExpression['paramTypes'] = [];
    const defaults: FunctionExpression['defaults'] = [];
    const optional: boolean[] = [];
    const parameters = this.items(TokenType.RPAREN, () => {
      const name = this.identifier();
      const question = this.take(TokenType.QUESTION);
      optional.push(!!question);
      paramTypes.push(this.annotation());

      if (question && this.at(TokenType.EQUALS)) {
        this.fail("A parameter with a default doesn't need a '?'", question);
      }

      defaults.push(
        this.take(TokenType.EQUALS)
          ? this.parseExpression()
          : undefined
      );

      return name;
    });

    return {
      parameters,
      paramTypes,
      defaults,
      optional
    };
  }

  private functionExpression (
    {
      parameters,
      paramTypes,
      defaults,
      optional
    }: ReturnType<ASTBuilder['parameters']>,
    warp: boolean,
    body: Block,
    returnType?: TypeSyntax
  ): FunctionExpression {
    return {
      type: NodeType.FunctionExpression,
      params: parameters.map(token => token.value),
      warp,
      body: this.named(body, ...parameters),
      ...(paramTypes.some(Boolean) && {
        paramTypes
      }),
      ...(defaults.some(Boolean) && {
        defaults
      }),
      ...(optional.includes(true) && {
        optional
      }),
      ...(returnType && {
        returnType
      })
    };
  }

  /**
   * checks if a paren starts arrow function parameters by peeking past its match.
   * @returns whether an arrow function starts here.
   */
  private arrowAhead () {
    const first = this.tokens[this.pos + 1].type;

    // params are names, so anything else is just a normal group
    if (first !== TokenType.IDENTIFIER && first !== TokenType.RPAREN) {
      return false;
    }

    let depth = 0;

    for (let i = this.pos; i < this.tokens.length; i++) {
      const { type } = this.tokens[i];

      if (type === TokenType.LPAREN) {
        depth++;
      } else if (type === TokenType.RPAREN && --depth === 0) {
        const next = this.tokens[i + 1];

        return next.type === TokenType.OPERATOR && next.value === '->';
      } else if (type === TokenType.SEMICOLON || type === TokenType.EOF) {
        return false;
      }
    }

    return false;
  }

  /**
   * reads an arrow function, turning a body without braces into a single return.
   * one with braces is just a shorter way to write a normal function.
   * @returns the function expression, ready for inlining like any tiny function.
   */
  parseArrow (): FunctionExpression {
    const parameters = this.take(TokenType.LPAREN)
      ? this.parameters()
      : {
          parameters: [this.identifier()],
          paramTypes: [],
          defaults: [],
          optional: []
        };
    this.expect(TokenType.OPERATOR, '->');

    if (opensBlock(this.tokens.slice(this.pos, this.pos + 3))) {
      return this.functionExpression(parameters, false, this.parseBlock());
    }

    const start = this.current();
    const value = this.parseExpression();

    return {
      ...this.functionExpression(parameters, false, {
        type: NodeType.Block,
        body: [
          this.locate({
            type: NodeType.ReturnStatement,
            value
          }, start)
        ]
      }),
      arrow: true
    };
  }

  /**
   * reads imports and exports, including declarations and type-only names.
   * @returns the import, export, or exported declaration.
   */
  private moduleStatement (): Statement {
    const exporting = this.advance().value === 'export';
    const next = this.tokens[this.pos + 1];
    const type = this.at(TokenType.IDENTIFIER, Keyword.type);

    if (
      exporting &&
      (this.at(TokenType.KEYWORD, 'struct') ||
        this.at(TokenType.KEYWORD, 'enum') ||
        (type && this.tokens[this.pos + 2]?.type === TokenType.EQUALS))
    ) {
      return this.declaration(true);
    }

    let typeOnly =
      type &&
      (exporting ? next.type !== TokenType.SEMICOLON : next.value !== 'from');
    const allowsInline = !exporting && !typeOnly;
    const types: boolean[] = [];

    if (typeOnly) {
      this.typeTokens.push(this.advance());
    }

    const defaultImport = !this.take(TokenType.LBRACE);
    const pairs = defaultImport
      ? [this.identifier()].map(token => [token, token])
      : this.items(TokenType.RBRACE, () => {
          types.push(allowsInline && this.inlineType());

          return this.renamed();
        });
    const inline = types.includes(true);
    typeOnly ||= inline && !types.includes(false);
    const renamed = pairs.some(([before, after]) => before !== after);
    // imports put the outside name first, exports put it last
    const outside = pairs.map(pair => pair[exporting ? 1 : 0]);
    const tokens = pairs.map(pair => pair[exporting ? 0 : 1]);
    const spec = {
      names: tokens.map(token => token.value),
      ...(renamed && {
        outside: outside.map(token => token.value)
      }),
      ...(typeOnly && {
        typeOnly
      }),
      ...(inline && {
        types
      })
    };
    const finish = (statement: Statement) => {
      if (renamed) {
        sourceOf(statement).outside = outside;
      }

      return this.named(statement, ...tokens);
    };

    if (exporting) {
      this.expect(TokenType.SEMICOLON);

      return finish({
        type: NodeType.ExportStatement,
        ...spec
      });
    }

    this.expect(TokenType.IDENTIFIER, 'from');

    const source = String(this.expect(TokenType.STRING).value);
    this.expect(TokenType.SEMICOLON);

    return finish({
      type: NodeType.ImportStatement,
      source,
      defaultImport,
      ...spec
    });
  }

  /**
   * reads the `type` in front of a single import, unless that is its name.
   * @returns whether the import is just a type.
   */
  private inlineType () {
    const next = this.tokens[this.pos + 1];

    if (
      !this.at(TokenType.IDENTIFIER, Keyword.type) ||
      next.type !== TokenType.IDENTIFIER ||
      next.value === Keyword.as
    ) {
      return false;
    }

    this.typeTokens.push(this.advance());

    return true;
  }

  /**
   * reads a name in import or export braces, which `as` can give another name.
   * @returns the names before and after `as`, or the same one twice.
   */
  private renamed () {
    const before = this.identifier();
    const after = this.take(TokenType.IDENTIFIER, Keyword.as)
      ? this.identifier()
      : before;

    return [before, after];
  }

  /**
   * reads a type alias, struct, or enum and records its declared names.
   * @param exported - whether other modules can import this declaration.
   * @returns the type, struct, or enum declaration.
   */
  private declaration (exported: boolean): Statement {
    const keyword = this.advance();
    const name = this.identifier();
    const spec = {
      name: name.value,
      ...(exported && {
        exported
      })
    };

    if (keyword.value === 'type') {
      this.typeTokens.push(keyword);
    }

    this.typeTokens.push(name);

    if (keyword.value === 'type') {
      this.expect(TokenType.EQUALS);

      const annotation = this.parseType();
      this.expect(TokenType.SEMICOLON);

      return this.named({
        type: NodeType.TypeDeclaration,
        ...spec,
        annotation
      }, name);
    }

    this.expect(TokenType.LBRACE);

    if (keyword.value === 'struct') {
      const properties = this.items(TokenType.RBRACE, () => {
        const { type } = this.tokens[this.pos + 1];
        const readonly =
          (type === TokenType.IDENTIFIER || type === TokenType.KEYWORD) &&
          !!this.take(TokenType.IDENTIFIER, Keyword.readonly);
        const token = this.property();

        return this.locate({
          name: String(token.value),
          annotation: this.annotation(),
          ...(readonly && {
            readonly
          })
        }, token);
      });
      this.take(TokenType.SEMICOLON);

      return this.named({
        type: NodeType.StructDeclaration,
        ...spec,
        properties
      }, name);
    }

    let next: number | undefined = 0;
    const members: EnumDeclaration['members'] = this.items(TokenType.RBRACE, () => {
      const token = this.property();
      const key = String(token.value);
      const value = this.take(TokenType.EQUALS) ? this.literal() : (next ?? key);
      next = typeof value === 'number' ? value + 1 : undefined;

      return this.locate({
        name: key,
        value
      }, token);
    });
    this.take(TokenType.SEMICOLON);

    return this.named({
      type: NodeType.EnumDeclaration,
      ...spec,
      members
    }, name);
  }

  /**
   * reads a literal value for a type or enum member.
   * @returns the string, number, or boolean value.
   * @throws {Error} when the next token is not a supported literal.
   */
  private literal (): Literal['value'] {
    if (this.at(TokenType.STRING) || this.at(TokenType.NUMBER)) {
      return this.advance().value;
    }

    if (this.take(TokenType.OPERATOR, '-')) {
      return -Number(this.expect(TokenType.NUMBER).value);
    }

    if (this.take(TokenType.KEYWORD, 'true')) {
      return true;
    }

    if (this.take(TokenType.KEYWORD, 'false')) {
      return false;
    }

    this.fail('Expected a string, number, or boolean');
  }

  private annotation () {
    if (this.take(TokenType.COLON)) {
      return this.parseType();
    }
  }

  /**
   * reads a type with array suffixes and union members.
   * @returns the parsed type syntax.
   */
  private parseType (): TypeSyntax {
    const start = this.current();
    const members: TypeSyntax[] = [];

    do {
      const token = this.current();
      let element = this.primaryType(token);

      while (this.take(TokenType.LBRACKET)) {
        this.expect(TokenType.RBRACKET);
        element = this.locate({
          kind: 'array',
          element
        }, token);
      }

      members.push(element);
    } while (this.take(TokenType.OPERATOR, '|'));

    if (members.length === 1) {
      return members[0];
    }

    return this.locate({
      kind: 'union',
      members
    }, start);
  }

  /**
   * reads a named, literal, grouped, or function type.
   * @param token - starting token used for source notes.
   * @returns the type before array suffixes or unions.
   */
  private primaryType (token: Token): TypeSyntax {
    if (this.take(TokenType.LPAREN)) {
      const next = this.tokens[this.pos + 1]?.type;

      if (
        !this.at(TokenType.RPAREN) &&
        next !== TokenType.COLON &&
        next !== TokenType.QUESTION
      ) {
        const group = this.parseType();
        this.expect(TokenType.RPAREN);

        return group;
      }

      const params = this.items(TokenType.RPAREN, () => {
        const name = this.identifier().value;
        const optional = !!this.take(TokenType.QUESTION);
        this.expect(TokenType.COLON);

        return {
          name,
          annotation: this.parseType(),
          ...(optional && {
            optional
          })
        };
      });
      this.expect(TokenType.OPERATOR, '->');

      return this.locate({
        kind: 'function',
        params,
        result: this.parseType()
      }, token);
    }

    if (!this.at(TokenType.IDENTIFIER)) {
      return this.locate({
        kind: 'literal',
        value: this.literal()
      }, token);
    }

    let last = this.identifier();
    let name = last.value;

    // types from another file, like stuff.Player
    while (this.take(TokenType.DOT)) {
      last = this.identifier();
      name += `.${last.value}`;
    }

    this.typeTokens.push(last);

    const args: TypeSyntax[] = [];

    if (this.take(TokenType.COMPARISON, '<')) {
      do {
        args.push(this.parseType());
      } while (this.take(TokenType.COMMA));

      // leave the '=' for the assignment after the type.
      const close = this.current();

      if (this.at(TokenType.COMPARISON, '>=')) {
        this.tokens[this.pos] = {
          ...close,
          type: TokenType.EQUALS,
          value: '=',
          col: close.col + 1
        };
      } else {
        this.expect(TokenType.COMPARISON, '>');
      }
    }

    return this.locate({
      kind: 'reference',
      name,
      args
    }, last);
  }

  /**
   * reads an expression between parentheses.
   * @returns the expression inside the parentheses.
   */
  private group () {
    this.expect(TokenType.LPAREN);

    const value = this.parseExpression();
    this.expect(TokenType.RPAREN);

    return value;
  }

  /**
   * reads an expression, including a trailing conditional expression.
   * @returns the parsed expression.
   */
  parseExpression (): Expression {
    const start = this.current();
    const test = this.binary(1);

    if (!this.take(TokenType.QUESTION)) {
      return test;
    }

    const consequent = this.parseExpression();
    this.expect(TokenType.COLON);

    return this.locate({
      type: NodeType.ConditionalExpression,
      test,
      consequent,
      alternate: this.parseExpression()
    }, start);
  }

  /**
   * groups binary operators by precedence, starting at the given minimum.
   * @param minimum - lowest operator precedence to consume.
   * @returns the expression grouped by precedence.
   */
  private binary (minimum: number): Expression {
    const start = this.current();
    let left = this.unary();

    while (this.at(TokenType.OPERATOR) || this.at(TokenType.COMPARISON)) {
      const operator = String(this.current().value);
      const rank = precedence[operator];

      if (!rank || rank < minimum) {
        break;
      }

      this.advance();
      left = this.locate({
        type: NodeType.BinaryExpression,
        operator,
        left,
        right: this.binary(rank + 1)
      }, start);
    }

    return left;
  }

  /**
   * reads leading negation operators before calls and other expressions.
   * @returns the expression with any leading negation operators.
   */
  private unary (): Expression {
    const token = this.take(TokenType.NOT) || this.take(TokenType.OPERATOR, '-');

    if (!token) {
      return this.parseCallExpression();
    }

    return this.locate({
      type: NodeType.UnaryExpression,
      operator: String(token.value),
      value: this.unary()
    }, token);
  }

  /**
   * reads chained calls, member access, indexing, and a trailing update.
   * @returns the expression after calls, access, and updates.
   */
  parseCallExpression (): Expression {
    const start = this.current();
    let value = this.locate(this.parsePrimary(), start);

    while (true) {
      if (this.take(TokenType.LBRACKET)) {
        const index = this.parseExpression();
        this.expect(TokenType.RBRACKET);
        value = this.locate({
          type: NodeType.IndexExpression,
          object: value,
          index
        }, start);
      } else if (this.at(TokenType.DOT)) {
        value = this.parseMemberExpression(value);
      } else if (this.take(TokenType.LPAREN)) {
        const args = this.items(TokenType.RPAREN, () => this.parseExpression());
        value = this.locate({
          type: NodeType.CallExpression,
          callee: value,
          arguments: args
        }, start);
      } else {
        break;
      }
    }

    const update =
      this.take(TokenType.OPERATOR, '++') || this.take(TokenType.OPERATOR, '--');

    if (!update) {
      return value;
    }

    return this.locate({
      type: NodeType.UpdateExpression,
      operator: String(update.value),
      argument: value
    }, start);
  }

  /**
   * reads a property after a dot, allowing keywords as property names.
   * @param object - expression before the dot.
   * @returns the member access with its property position attached.
   */
  parseMemberExpression (object: Expression): MemberExpression {
    this.advance();

    const token = this.property();

    return this.locate({
      type: NodeType.MemberExpression,
      object,
      property: String(token.value)
    }, token);
  }

  // the editor swaps in its own parser here
  protected nested () {
    return new ASTBuilder();
  }

  /**
   * turns a template token into its text pieces and the expressions between them.
   * @param token - template token from the tokenizer.
   * @returns the template literal.
   * @throws {Error} when a `${ }` part is empty or holds more than one expression.
   */
  private template (token: Token): TemplateLiteral {
    const { quasis, expressions } = token.template;

    return {
      type: NodeType.TemplateLiteral,
      quasis,
      expressions: expressions.map(tokens => {
        const parser = this.nested();
        parser.tokens = tokens;
        parser.typeTokens = this.typeTokens;
        parser.region = 'template part';

        if (parser.isAtEnd()) {
          parser.fail('Expected an expression inside the template part');
        }

        const expression = parser.parseExpression();

        if (!parser.isAtEnd()) {
          parser.fail('Expected } to close the template part');
        }

        return expression;
      })
    };
  }

  /**
   * reads a literal, name, function, or grouped expression.
   * @returns the starting expression before calls or operators.
   */
  parsePrimary (): Expression {
    const token = this.current();

    switch (token.type) {
      case TokenType.LPAREN:
        return this.arrowAhead() ? this.parseArrow() : this.group();
      case TokenType.LBRACKET:
        this.advance();

        return {
          type: NodeType.ArrayExpression,
          elements: this.items(TokenType.RBRACKET, () => this.parseExpression())
        };

      case TokenType.LBRACE: {
        this.advance();

        const properties = this.items(TokenType.RBRACE, () => {
          const key = this.property();
          const name = String(key.value);
          let value: Expression;

          if (this.take(TokenType.COLON)) {
            value = this.parseExpression();
          } else {
            this.rejectReserved(key);
            value = this.locate({
              type: NodeType.Identifier,
              name
            }, key);
          }

          return this.locate({
            name,
            value
          }, key);
        });

        return {
          type: NodeType.StructLiteral,
          properties
        };
      }

      case TokenType.NUMBER:
        return {
          type: NodeType.NumberLiteral,
          value: Number(this.advance().value)
        };
      case TokenType.STRING:
        return {
          type: NodeType.StringLiteral,
          value: String(this.advance().value)
        };
      case TokenType.TEMPLATE:
        return this.template(this.advance());
      case TokenType.IDENTIFIER:
        if (this.tokens[this.pos + 1].value === '->') {
          return this.parseArrow();
        }

        return {
          type: NodeType.Identifier,
          name: this.identifier().value
        };
      case TokenType.KEYWORD:
        if (token.value === 'function' || token.value === 'function*') {
          return this.functionBody(this.advance());
        }

        if (token.value === 'true' || token.value === 'false') {
          return {
            type: NodeType.BooleanLiteral,
            value: this.advance().value === 'true'
          };
        }

        this.fail(`Unexpected keyword '${token.value}'`);

      case TokenType.EOF:
        this.fail(`Unexpected end of the ${this.region}`);

      default:
        this.fail(`Unexpected token ${token.type} '${token.value}'`);
    }
  }
}
