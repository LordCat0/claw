import {
  Keyword,
  TokenType,
  type Token
} from './types.ts';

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

    while (this.pos < source.length) {
      const char = source[this.pos];
      const pair = source.slice(this.pos, this.pos + 2);

      if (/\s/.test(char)) {
        this.skip(1);
      } else if (pair === '//') {
        this.skipLineComment();
      } else if (pair === '/*') {
        this.skipBlockComment();
      } else if (char === '"' || char === "'") {
        this.readString(char);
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

    this.push(TokenType.EOF, null);

    return this.tokens;
  }

  push (type: TokenType, value: Token['value']) {
    this.tokens.push({
      type,
      value,
      line: this.line,
      col: this.col
    });
  }

  private fail (message: string): never {
    throw new Error(`${message} at line ${this.line}, col ${this.col}`);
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
    const keyword = word !== Keyword.type && Object.hasOwn(Keyword, word);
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
        const escape = this.source[++end];
        value += escape === 'n' ? '\n' : escape === 't' ? '\t' : escape;
      } else {
        value += char;
      }

      end++;
    }

    this.col += Math.min(end, this.source.length) - this.pos;
    this.fail('Unterminated string');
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
