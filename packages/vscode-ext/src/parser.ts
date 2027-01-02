import ASTBuilder, { sourceOf } from '../../compiler/src/ast.ts';
import Tokenizer from '../../compiler/src/tokenizer.ts';
import {
  Keyword,
  NodeType,
  TokenType,
  type Block,
  type Expression,
  type Statement,
  type Token
} from '../../compiler/src/types.ts';
import ClawSyntaxError from '../../compiler/src/util/syntax-error.ts';

export interface Range {
  start: number;
  end: number;
}

export interface SourceToken extends Token, Range {}

export interface Problem extends Range {
  message: string;
}

const invalidString = 'INVALID_STRING' as TokenType;

const nesting: Partial<Record<TokenType, number>> = {
  [TokenType.LPAREN]: 1,
  [TokenType.LBRACKET]: 1,
  [TokenType.LBRACE]: 1,
  [TokenType.RPAREN]: -1,
  [TokenType.RBRACKET]: -1,
  [TokenType.RBRACE]: -1
};

class SourceTokenizer extends Tokenizer {
  ignored: Range[] = [];
  errors: Problem[] = [];
  private inTemplate = false;
  private parts: { start: number; inner: SourceTokenizer }[] = [];

  nested (start: number) {
    const inner = new SourceTokenizer();
    inner.inTemplate = true;
    inner.ignored = this.ignored;
    this.parts.push({ start, inner });
    return inner;
  }

  readTemplate () {
    const { pos, source } = this;
    this.parts = [];
    try {
      super.readTemplate();
    } finally {
      let start = pos;
      for (const part of this.parts) {
        this.ignored.push({
          start,
          end: part.start - 1
        });
        start = part.inner.pos;
      }
      if (start === pos || source[start] === '}') {
        this.ignored.push({
          start,
          end: this.pos === pos ? source.length : this.pos
        });
      }
    }
  }

  readString (quote: string) {
    const { pos, line, col } = this;
    let end: number;
    try {
      super.readString(quote);
      end = this.pos;
      const lines = this.source.slice(pos, this.pos).split('\n');
      if (lines.length > 1) {
        this.line += lines.length - 1;
        this.col = lines.at(-1).length + 1;
      }
      Object.assign(this.tokens.at(-1), {
        line,
        col,
        length: this.pos - pos
      });
    } catch (error) {
      // the template around an open string reports it instead
      if (this.inTemplate || !(error instanceof Error) || !error.message.startsWith('Unterminated string')) {
        throw error;
      }
      const newline = this.source.indexOf('\n', pos);
      this.pos = newline === -1 ? this.source.length : newline;
      this.col = col;
      end = this.source[this.pos - 1] === '\r' ? this.pos - 1 : this.pos;
      this.push(invalidString, this.source.slice(pos, end));
      this.col += this.pos - pos;
      this.errors.push({
        message: 'Unterminated string',
        start: pos,
        end
      });
    }
    this.ignored.push({
      start: pos,
      end
    });
  }

  readNumber () {
    const start = this.pos;
    super.readNumber();
    Object.assign(this.tokens.at(-1), { length: this.pos - start });
  }

  skipLineComment () {
    const start = this.pos;
    super.skipLineComment();
    this.ignored.push({
      start,
      end: this.pos
    });
  }

  skipBlockComment () {
    const start = this.pos;
    try {
      super.skipBlockComment();
    } finally {
      this.ignored.push({
        start,
        end: this.pos
      });
    }
  }
}

class EditorParser extends ASTBuilder {
  declare tokens: SourceToken[];
  errors: Problem[] = [];
  spans = new WeakMap<Statement, { first: SourceToken; end: number; open?: boolean }>();
  expressions = new WeakMap<Expression, Range>();
  // whether the current statement holds a function whose scope is worth keeping
  private hasFunction = false;

  nested () {
    const parser = new EditorParser();
    parser.errors = this.errors;
    parser.spans = this.spans;
    parser.expressions = this.expressions;
    return parser;
  }

  current () {
    return this.tokens[this.pos];
  }

  expect (type: TokenType, value?: string) {
    try {
      return super.expect(type, value);
    } catch (error) {
      const previous = this.tokens[this.pos - 1];
      const next = this.current();
      const closes = type === TokenType.RPAREN || type === TokenType.RBRACKET || type === TokenType.SEMICOLON;
      const ended = this.isAtEnd() || next.type === TokenType.SEMICOLON ||
        next.type === TokenType.RBRACE || next.line > previous?.line;
      if (!this.hasFunction || !closes || !ended) {
        throw error;
      }

      // Pretend the token is there so a half-typed call keeps its callback.
      if (previous.type !== invalidString) {
        this.recordError(error);
      }
      return previous;
    }
  }

  parseBlock (): Block {
    const first = this.current();
    this.expect(TokenType.LBRACE);

    const block: Block = {
      type: NodeType.Block,
      body: []
    };
    while (!this.isAtEnd() && this.current().type !== TokenType.RBRACE) {
      block.body.push(...this.parseStatements());
    }

    const end = this.current().end;
    const open = this.isAtEnd();
    if (open) {
      this.addError('Expected RBRACE before the end of the file', this.current());
    } else {
      this.advance();
    }
    this.spans.set(block, {
      first,
      end,
      open
    });
    return block;
  }

  parseIf () {
    const first = this.pos;
    const statement = super.parseIf();
    this.recordSpan(statement, first);
    return statement;
  }

  parsePrimary () {
    const first = this.pos;
    const expression = super.parsePrimary();
    this.recordExpression(expression, this.tokens[first]);
    if (expression.type === NodeType.FunctionExpression) {
      this.hasFunction = true;
    }
    return expression;
  }

  parseArrow () {
    const first = this.pos;
    const arrow = super.parseArrow();
    let start: number;
    if (arrow.arrow) {
      const [result] = arrow.body.body;
      start = this.tokens.indexOf(sourceOf<SourceToken>(result).location, first);
      this.recordSpan(result, start);
      // A short arrow has no closing brace, so its scope runs up to the next token.
      this.spans.set(arrow.body, {
        first: this.tokens[first],
        end: this.current().start,
        open: true
      });
    } else {
      const span = this.spans.get(arrow.body);
      start = this.tokens.indexOf(span.first, first);
      span.first = this.tokens[first];
    }
    // Keep the function's hover off a parameter that starts the arrow.
    sourceOf(arrow).location = this.tokens[start - 1];
    return arrow;
  }

  parseCallExpression () {
    const first = this.current();
    const expression = super.parseCallExpression();
    this.recordExpression(expression, first);
    return expression;
  }

  parseExpression () {
    const first = this.pos;
    let expression: Expression;
    try {
      expression = super.parseExpression();
    } catch (error) {
      if (this.tokens[first - 1]?.value !== '->') {
        throw error;
      }
      // A broken arrow body becomes an empty return so its parameters stay known.
      this.recordError(error);
      this.skipArrowBody(first);
      return;
    }
    this.recordExpression(expression, this.tokens[first]);
    return expression;
  }

  skipArrowBody (first: number) {
    const failed = this.pos;
    let depth = 0;
    for (this.pos = first; !this.isAtEnd(); this.advance()) {
      const { type, line } = this.current();
      const change = nesting[type] || 0;
      if (this.pos >= failed && (type === TokenType.SEMICOLON || (depth <= 0 &&
          (change < 0 || type === TokenType.COMMA || type === TokenType.COLON ||
            line > this.tokens[failed].line)))) {
        break;
      }
      depth += change;
    }
  }

  parseMemberExpression (object: Expression) {
    const member = super.parseMemberExpression(object);
    this.expressions.set(member, this.tokens[this.pos - 1]);
    return member;
  }

  recordExpression (expression: Expression, first: SourceToken) {
    if (!this.expressions.has(expression)) {
      this.expressions.set(expression, {
        start: first.start,
        end: this.tokens[this.pos - 1].end
      });
    }
  }

  parseStatements (): Statement[] {
    const first = this.pos;
    if (this.isAtEnd()) {
      return super.parseStatements();
    }

    const { hasFunction } = this;
    this.hasFunction = false;
    let statements: Statement[];
    try {
      statements = super.parseStatements();
    } catch (error) {
      this.recordError(error);

      // Keep parsing at the next statement or enclosing block boundary.
      this.pos = Math.max(this.pos, first + 1);
      while (!this.isAtEnd()) {
        const next = this.current();
        if (next.type === TokenType.SEMICOLON) {
          this.advance();
          break;
        }
        if (next.type === TokenType.RBRACE || next.value === Keyword.case ||
            next.value === Keyword.default || next.line > this.tokens[first].line) {
          break;
        }
        this.advance();
      }

      statements = [{
        type: NodeType.Block,
        body: []
      }];
    }
    this.hasFunction = hasFunction;

    for (const statement of statements) {
      if (!this.spans.has(statement)) {
        this.recordSpan(statement, first);
      }
    }
    return statements;
  }

  recordSpan (statement: Statement, first: number) {
    this.spans.set(statement, {
      first: this.tokens[first],
      end: this.tokens[this.pos - 1].end
    });
  }

  recordError (error: unknown) {
    if (!(error instanceof ClawSyntaxError)) {
      throw error;
    }

    const previous = this.tokens[this.pos - 1];
    const token = previous?.line === error.line && previous.col === error.col
      ? previous
      : this.current();
    if (token.type !== invalidString) {
      this.addError(error.reason, token);
    }
  }

  addError (message: string, { start, end }: Range) {
    const previous = this.errors.at(-1);
    if (previous?.start !== start) {
      this.errors.push({
        message,
        start,
        end
      });
    }
  }
}

function flatten (tokens: SourceToken[]): SourceToken[] {
  return tokens.flatMap(token => {
    const parts = (token.template?.expressions || []) as SourceToken[][];
    return [token, ...parts.flatMap(flatten)];
  });
}

export function parse (source: string) {
  const tokenizer = new SourceTokenizer();
  const parser = new EditorParser();
  const lineStarts = [0];
  for (const newline of source.matchAll(/\n/g)) {
    lineStarts.push(newline.index + 1);
  }

  let lexicalError: Problem | undefined;
  try {
    tokenizer.tokenize(source);
  } catch (error) {
    if (!(error instanceof ClawSyntaxError)) {
      throw error;
    }
    const pos = Math.min(tokenizer.pos, source.length);
    const ignored = tokenizer.ignored.at(-1);
    lexicalError = {
      message: error.reason,
      // only an unclosed comment gets skipped before it fails
      start: pos === source.length ? ignored.start : pos,
      end: Math.min(source.length, pos + 1)
    };
    tokenizer.push(TokenType.EOF, null);
  }

  const place = (token: Token & { length?: number }): SourceToken => {
    const start = lineStarts[token.line - 1] + token.col - 1;
    const length = token.value === null ? 0 : (token.length || String(token.value).length);
    return {
      ...token,
      ...(token.template && {
        template: {
          ...token.template,
          expressions: token.template.expressions.map(tokens => tokens.map(place))
        }
      }),
      start,
      end: start + length
    };
  };
  const tokens = tokenizer.tokens.map(place);
  const program = parser.build(tokens);
  const errors = parser.errors.filter(error => !lexicalError || error.start < lexicalError.start);
  if (lexicalError) {
    errors.push(lexicalError);
  }
  errors.push(...tokenizer.errors);
  errors.sort((a, b) => a.start - b.start);

  return {
    program,
    errors,
    tokens: flatten(tokens),
    ignored: tokenizer.ignored,
    spans: parser.spans,
    expressions: parser.expressions,
    typeTokens: parser.typeTokens as SourceToken[]
  };
}
