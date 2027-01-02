import {
  Keyword,
  TokenType,
  reserved,
  type Token
} from './types.ts';
import ClawSyntaxError from './util/syntax-error.ts';

// these only mean something in a few spots, so they still work as names
const contextual: string[] = [Keyword.type, Keyword.as, Keyword.readonly];

const punctuation: Record<string, TokenType> = {
  '(': TokenType.LPAREN,
  ')': TokenType.RPAREN,
  '{': TokenType.LBRACE,
  '}': TokenType.RBRACE,
  '[': TokenType.LBRACKET,
  ']': TokenType.RBRACKET,
  ';': TokenType.SEMICOLON,
  ',': TokenType.COMMA,
  '.': TokenType.DOT,
  '?': TokenType.QUESTION,
  ':': TokenType.COLON,
  '=': TokenType.EQUALS,
  '!': TokenType.NOT
};

for (const operator of ['==', '!=', '<=', '>=', '<', '>']) {
  punctuation[operator] = TokenType.COMPARISON;
}

for (const operator of [
  '+',
  '-',
  '*',
  '/',
  '%',
  '|',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '++',
  '--',
  '&&',
  '||',
  '->'
]) {
  punctuation[operator] = TokenType.OPERATOR;
}

const escapes: Record<string, string> = {
  n: '\n',
  r: '\r',
  t: '\t'
};

export default class Tokenizer {
  tokens: Token[] = [];
  source = '';
  pos = 0;
  line = 1;
  col = 1;

  /**
   * reads the source from the start and adds an end marker.
   * @param source - claw source text.
   * @returns tokens with source positions and a final end marker.
   * @throws {Error} when a character is unknown or a string or comment is unclosed.
   */
  tokenize (source: string) {
    this.source = source;
    this.tokens = [];
    this.pos = 0;
    this.line = this.col = 1;
    this.scan(false);

    return this.tokens;
  }

  /**
   * reads tokens until the source ends, or until an unmatched closing brace inside a template.
   * @param nested - whether this is the inside of a template's `${ }`.
   * @returns {void}
   * @throws {Error} when a character is unknown or something is unclosed.
   */
  private scan (nested: boolean) {
    const source = this.source;
    let depth = 0;

    while (this.pos < source.length) {
      const char = source[this.pos];
      const pair = source.slice(this.pos, this.pos + 2);

      if (nested && char === '}' && depth === 0) {
        this.push(TokenType.EOF, null);

        return;
      }

      if (char === '{') {
        depth++;
      } else if (char === '}') {
        depth--;
      }

      if (/\s/.test(char)) {
        this.skip(1);
      } else if (pair === '//') {
        this.skipLineComment();
      } else if (pair === '/*') {
        this.skipBlockComment();
      } else if (char === '"' || char === "'") {
        this.readString(char);
      } else if (char === '`') {
        this.readTemplate();
      } else if (/^\.?\d/.test(pair)) {
        this.readNumber();
      } else if (/[a-zA-Z_]/.test(char)) {
        this.readIdentifier();
      } else {
        const symbol = punctuation[pair] ? pair : char;

        if (!punctuation[symbol]) {
          this.fail(`Unexpected character '${char}'`);
        }

        this.push(punctuation[symbol], symbol);
        this.skip(symbol.length);
      }
    }

    if (nested) {
      this.fail('Unterminated template string');
    }

    this.push(TokenType.EOF, null);
  }

  // the editor swaps in its own tokenizer here
  protected nested (_start: number) {
    return new Tokenizer();
  }

  push (type: TokenType, value: Token['value']) {
    this.tokens.push({
      type,
      value,
      line: this.line,
      col: this.col
    });
  }

  private fail (message: string, pos = this.pos): never {
    const lines = this.source.slice(0, pos).split('\n');

    throw new ClawSyntaxError(message, {
      line: lines.length,
      col: lines.at(-1).length + 1
    });
  }

  /**
   * moves past text while tracking line and column positions.
   * @param length - number of source characters to consume.
   * @returns {void}
   */
  private skip (length: number) {
    const end = this.pos + length;

    while (this.pos < end) {
      if (this.source[this.pos++] === '\n') {
        this.line++;
        this.col = 1;
      } else {
        this.col++;
      }
    }
  }

  /**
   * matches a sticky pattern at the current source position.
   * @param pattern - sticky regular expression to run at the current position.
   * @returns the matched text.
   */
  private match (pattern: RegExp) {
    pattern.lastIndex = this.pos;

    return pattern.exec(this.source)[0];
  }

  /**
   * decodes the escape that starts at a backslash.
   * @param pos - position of the backslash.
   * @returns the decoded text and the position of its last source character.
   */
  private readEscape (pos: number) {
    const pattern = /\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|\r?(\n)|([^]))/y;
    pattern.lastIndex = pos;

    const [text, byte, unit, newline, letter = ''] = pattern.exec(this.source) ?? ['\\'];
    const code = byte ?? unit;

    return {
      value: code ? String.fromCharCode(parseInt(code, 16)) : newline ?? escapes[letter] ?? letter,
      end: pos + text.length - 1
    };
  }

  readNumber () {
    const text = this.match(/(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y);
    this.push(TokenType.NUMBER, Number(text));
    this.skip(text.length);
  }

  /**
   * reads a name or keyword, including the star in a warp function.
   * @returns {void}
   */
  readIdentifier () {
    const word = this.match(/function\*|\w+/y);
    const keyword =
      reserved.includes(word) ||
      (!contextual.includes(word) && Object.hasOwn(Keyword, word));
    this.push(keyword ? TokenType.KEYWORD : TokenType.IDENTIFIER, word);
    this.skip(word.length);
  }

  /**
   * reads a quoted string, decoding escapes and rejecting line breaks.
   * @param quote - opening quote character to match at the end.
   * @returns {void}
   * @throws {Error} when the string has a line break or no closing quote.
   */
  readString (quote: string) {
    let end = this.pos + 1;
    let value = '';

    while (end < this.source.length) {
      const char = this.source[end];

      if (char === quote) {
        this.push(TokenType.STRING, value);
        this.skip(end + 1 - this.pos);

        return;
      }

      if (char === '\n') {
        break;
      }

      if (char === '\\') {
        const escape = this.readEscape(end);
        value += escape.value;
        end = escape.end;
      } else {
        value += char;
      }

      end++;
    }

    this.fail('Unterminated string', end);
  }

  /**
   * reads a backtick string, tokenizing each `${ }` part on the side.
   * @returns {void}
   * @throws {Error} when the template or one of its parts is never closed.
   */
  readTemplate () {
    const quasis: string[] = [];
    const expressions: Token[][] = [];
    let end = this.pos + 1;
    let value = '';

    while (end < this.source.length) {
      const char = this.source[end];

      if (char === '`') {
        quasis.push(value);
        this.push(TokenType.TEMPLATE, null);
        this.tokens.at(-1).template = {
          quasis,
          expressions
        };
        this.skip(end + 1 - this.pos);

        return;
      }

      if (char === '$' && this.source[end + 1] === '{') {
        // a tiny tokenizer walks the inside and stops at the matching brace
        const inner = this.nested(end + 2);
        inner.source = this.source;
        inner.pos = this.pos;
        inner.line = this.line;
        inner.col = this.col;
        inner.skip(end + 2 - this.pos);
        inner.scan(true);

        quasis.push(value);
        expressions.push(inner.tokens);
        value = '';
        end = inner.pos + 1;
        continue;
      }

      if (char === '\\') {
        const escape = this.readEscape(end);
        value += escape.value;
        end = escape.end;
      } else if (char !== '\r' || this.source[end + 1] !== '\n') {
        // windows line endings count as one plain line break
        value += char;
      }

      end++;
    }

    this.fail('Unterminated template string', end);
  }

  skipLineComment () {
    const end = this.source.indexOf('\n', this.pos + 2);
    this.skip((end < 0 ? this.source.length : end) - this.pos);
  }

  /**
   * skips a block comment and reports a missing closing marker.
   * @returns {void}
   * @throws {Error} when the closing comment marker is missing.
   */
  skipBlockComment () {
    const end = this.source.indexOf('*/', this.pos + 2);
    this.skip((end < 0 ? this.source.length : end + 2) - this.pos);

    if (end < 0) {
      this.fail('Unterminated block comment');
    }
  }
}
