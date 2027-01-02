import ASTBuilder, { opensBlock } from './ast.ts';
import Tokenizer from './tokenizer.ts';
import { TokenType, type Token } from './types.ts';

interface Piece {
  text: string;
  start: number;
  end: number;
  token?: Token;
  comment?: 'line' | 'block';
}

type FrameKind = 'top' | 'block' | 'switch' | 'paren' | 'bracket' | 'literal' | 'decl';

interface Frame {
  kind: FrameKind;
  indent: number;
  owner: string | null;
  ternary: number;
  generic: number;
  type: boolean;
  typeAlias: boolean;
  awaitingCase: boolean;
  caseOpen: boolean;
}

type Role =
  | 'plain'
  | 'property'
  | 'unary'
  | 'postfix'
  | 'generic-open'
  | 'generic-close'
  | 'tight-colon'
  | 'case-colon'
  | 'optional';

interface Written {
  piece: Piece;
  role: Role;
  ends: boolean;
  frame?: Frame;
}

const indentUnit = '  ';
const glued = [
  '==',
  '!=',
  '<=',
  '>=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '++',
  '--',
  '&&',
  '||',
  '->',
  '//',
  '/*'
];
const statementFrames: FrameKind[] = ['top', 'block', 'switch'];
const closers: TokenType[] = [TokenType.RBRACE, TokenType.RPAREN, TokenType.RBRACKET];
const tightBefore: TokenType[] = [
  TokenType.COMMA,
  TokenType.SEMICOLON,
  TokenType.RPAREN,
  TokenType.RBRACKET,
  TokenType.DOT
];
const tightAfter: TokenType[] = [TokenType.LPAREN, TokenType.LBRACKET, TokenType.DOT];
const tightRoles: Role[] = [
  'postfix',
  'generic-open',
  'generic-close',
  'tight-colon',
  'case-colon',
  'optional'
];

class SourceTokenizer extends Tokenizer {
  pieces: Piece[] = [];

  push (type: TokenType, value: Token['value']) {
    super.push(type, value);

    if (type !== TokenType.EOF) {
      this.pieces.push({
        text: '',
        start: this.pos,
        end: this.pos,
        token: this.tokens.at(-1)
      });
    }
  }

  skipLineComment () {
    const start = this.pos;
    super.skipLineComment();
    this.pieces.push({
      text: this.source.slice(start, this.pos).trimEnd(),
      start,
      end: this.pos,
      comment: 'line'
    });
  }

  skipBlockComment () {
    const start = this.pos;
    super.skipBlockComment();
    this.pieces.push({
      text: tidyBlockComment(this.source.slice(start, this.pos)),
      start,
      end: this.pos,
      comment: 'block'
    });
  }

  read (source: string) {
    this.pieces = [];
    this.tokenize(source);

    // tokens only learn their end once the next thing starts
    this.pieces.forEach((piece, index) => {
      if (piece.token) {
        const next = this.pieces[index + 1]?.start ?? source.length;
        piece.text = source.slice(piece.start, next).trimEnd();
        piece.end = piece.start + piece.text.length;
      }
    });

    return this.pieces;
  }
}

function tidyBlockComment (text: string) {
  return text.split('\n').map(line => line.trimEnd()).join('\n');
}

function isWord (piece: Piece | undefined, word: string) {
  return piece?.token?.type === TokenType.KEYWORD && piece.token.value === word;
}

// moves whitespace around and nothing else
export default class Formatter {
  private pieces: Piece[] = [];
  private stack: Frame[] = [];
  private lines: string[] = [];
  private line = '';
  private lineIndent = 0;
  private last: Written | null = null;
  private beforeLast: Written | null = null;
  private lastClosedOwner: string | null = null;
  private pendingBreak = false;
  private mustBreak = false;
  private commentSinceToken = false;

  format (source: string) {
    const text = source.replace(/\r\n/g, '\n');
    const tokenizer = new SourceTokenizer();
    const pieces = tokenizer.read(text);

    // refuse to tidy code that does not even parse
    new ASTBuilder().build(tokenizer.tokens);

    const result = this.print(pieces, text);
    this.verify(pieces, result);

    return result;
  }

  private print (pieces: Piece[], source: string) {
    this.pieces = pieces;
    this.stack = [this.frame('top', 0)];
    this.lines = [];
    this.line = '';
    this.lineIndent = 0;
    this.last = null;
    this.beforeLast = null;
    this.lastClosedOwner = null;
    this.pendingBreak = false;
    this.mustBreak = false;
    this.commentSinceToken = false;

    let previousEnd = 0;

    pieces.forEach((piece, index) => {
      const gap = source.slice(previousEnd, piece.start);
      const newlines = gap.split('\n').length - 1;
      previousEnd = piece.end;

      if (piece.comment) {
        this.writeComment(piece, newlines);
      } else {
        this.writeToken(piece, index, newlines);
      }
    });

    this.flush();

    while (this.lines.at(-1) === '') {
      this.lines.pop();
    }

    return this.lines.length ? `${this.lines.join('\n')}\n` : '';
  }

  private frame (kind: FrameKind, indent: number, owner: string | null = null): Frame {
    return {
      kind,
      indent,
      owner,
      ternary: 0,
      generic: 0,
      type: false,
      typeAlias: false,
      awaitingCase: false,
      caseOpen: false
    };
  }

  private get top () {
    return this.stack.at(-1);
  }

  private writeComment (piece: Piece, newlines: number) {
    if (newlines > 0 || !this.line) {
      this.newLine(piece, newlines);
      this.pendingBreak = false;
    } else if (!/[([]$/.test(this.line)) {
      this.line += ' ';
    }

    this.line += piece.text;
    this.commentSinceToken = true;
    this.mustBreak = piece.comment === 'line';
  }

  private writeToken (piece: Piece, index: number, newlines: number) {
    const token = piece.token;
    const top = this.top;
    const role = this.roleOf(piece, index);
    const closing = closers.includes(token.type);
    const kind = token.type === TokenType.LBRACE ? this.braceKind(index) : null;

    if (this.shouldBreak(piece, newlines, kind)) {
      this.newLine(piece, newlines);
    } else if (this.line && this.needsSpace(piece, role)) {
      this.line += ' ';
    }

    this.line += piece.text;
    this.pendingBreak = false;
    this.mustBreak = false;
    this.commentSinceToken = false;

    const written: Written = {
      piece,
      role,
      ends: false
    };

    if (kind) {
      top.type = false;
      written.frame = this.frame(kind, this.lineIndent);
      written.ends = kind === 'block' || kind === 'switch';
      this.pendingBreak = written.ends;
      this.stack.push(written.frame);
    } else if (token.type === TokenType.LPAREN || token.type === TokenType.LBRACKET) {
      const owner = this.parenOwner();
      const shape = token.type === TokenType.LPAREN ? 'paren' : 'bracket';
      const frame = this.frame(shape, this.lineIndent, owner);
      frame.type = top.type;
      this.stack.push(frame);
    } else if (closing) {
      // never pop the top frame, even when brackets are lopsided
      const frame = this.stack.length > 1 ? this.stack.pop() : top;
      this.lastClosedOwner = frame.owner;
      written.frame = frame;

      if (token.type === TokenType.RBRACE) {
        written.ends = true;
      }
    } else {
      this.track(piece, index, role, written);
    }

    this.beforeLast = this.last;
    this.last = written;
  }

  private track (piece: Piece, index: number, role: Role, written: Written) {
    const { type, value } = piece.token;
    const top = this.top;

    if (type === TokenType.SEMICOLON) {
      top.type = false;
      top.typeAlias = false;

      if (statementFrames.includes(top.kind)) {
        written.ends = true;
        this.pendingBreak = true;
      }
    } else if (type === TokenType.COMMA) {
      if (!top.generic) {
        top.type = false;
      }
    } else if (type === TokenType.EQUALS) {
      top.type = top.typeAlias;
      top.typeAlias = false;
    } else if (type === TokenType.QUESTION) {
      if (role !== 'optional') {
        top.ternary++;
      }
    } else if (type === TokenType.COLON) {
      if (role === 'case-colon') {
        top.awaitingCase = false;
        top.caseOpen = true;
        written.ends = true;
        this.pendingBreak = true;
      } else if (role === 'tight-colon' && top.kind !== 'literal') {
        top.type = true;
      } else if (role === 'plain') {
        top.ternary--;
      }
    } else if (type === TokenType.OPERATOR && value === '->') {
      // only function return types are types, arrow bodies are just code
      top.type ||= this.lastClosedOwner === 'function';
    } else if (role === 'generic-open') {
      top.generic++;
    } else if (role === 'generic-close') {
      top.generic--;

      if (value === '>=') {
        top.type = false;
      }
    } else if (type === TokenType.KEYWORD && role === 'plain') {
      if ((value === 'case' || value === 'default') && top.kind === 'switch') {
        top.awaitingCase = true;
      }
    } else if (type === TokenType.IDENTIFIER && value === 'type' && this.atStatementStart()) {
      const next = this.pieces.slice(index + 1).find(item => item.token);
      top.typeAlias = next?.token.type === TokenType.IDENTIFIER;
    }
  }

  private roleOf (piece: Piece, index: number): Role {
    const { type, value } = piece.token;
    const top = this.top;
    const previous = this.last;

    if (type === TokenType.KEYWORD && previous?.piece.token.type === TokenType.DOT) {
      return 'property';
    }

    if (type === TokenType.NOT || (type === TokenType.OPERATOR && value === '-' && !this.afterValue())) {
      return 'unary';
    }

    if (type === TokenType.OPERATOR && (value === '++' || value === '--')) {
      return 'postfix';
    }

    if (type === TokenType.QUESTION) {
      const next = this.pieces.slice(index + 1).find(item => item.token)?.token.type;

      // nothing to pick from means it marks a parameter instead
      if (
        next === TokenType.COLON ||
        next === TokenType.COMMA ||
        next === TokenType.RPAREN
      ) {
        return 'optional';
      }
    }

    if (type === TokenType.COMPARISON) {
      if (value === '<' && top.type && previous?.piece.token.type === TokenType.IDENTIFIER) {
        return 'generic-open';
      }

      if ((value === '>' || value === '>=') && top.generic > 0) {
        return 'generic-close';
      }
    }

    if (type === TokenType.COLON) {
      if (top.ternary > 0) {
        return 'plain';
      }

      return top.kind === 'switch' && top.awaitingCase ? 'case-colon' : 'tight-colon';
    }

    return 'plain';
  }

  private afterValue () {
    const previous = this.last;

    if (!previous) {
      return false;
    }

    const { type, value } = previous.piece.token;

    if (previous.role === 'property' || previous.role === 'postfix' || previous.role === 'generic-close') {
      return true;
    }

    if (type === TokenType.KEYWORD) {
      return value === 'true' || value === 'false';
    }

    return type === TokenType.NUMBER ||
      type === TokenType.STRING ||
      type === TokenType.TEMPLATE ||
      type === TokenType.IDENTIFIER ||
      type === TokenType.RPAREN ||
      type === TokenType.RBRACKET ||
      type === TokenType.RBRACE;
  }

  /**
   * finds the keyword that owns a paren, counting function names as functions.
   * @returns the owning keyword, or null for plain parens.
   */
  private parenOwner () {
    const last = this.last;

    if (last?.role !== 'plain') {
      return null;
    }

    const { type, value } = last.piece.token;

    if (type === TokenType.KEYWORD) {
      return String(value).startsWith('function') ? 'function' : String(value);
    }

    const before = this.beforeLast?.piece.token;

    if (
      type === TokenType.IDENTIFIER &&
      before?.type === TokenType.KEYWORD &&
      String(before.value).startsWith('function')
    ) {
      return 'function';
    }

    return null;
  }

  private atStatementStart () {
    return !this.last || this.last.ends || isWord(this.last.piece, 'export');
  }

  private braceKind (index: number): FrameKind {
    const top = this.top;
    const previous = this.last;

    if (top.type) {
      // a brace after a return type opens the function body
      return 'block';
    }

    if (!previous || previous.ends) {
      return 'block';
    }

    const token = previous.piece.token;

    if (token.value === '->') {
      const ahead = this.pieces
        .slice(index)
        .filter(item => item.token)
        .map(item => item.token);

      return opensBlock(ahead) ? 'block' : 'literal';
    }

    if (token.type === TokenType.RPAREN) {
      return this.lastClosedOwner === 'switch' ? 'switch' : 'block';
    }

    if (['else', 'try', 'catch'].some(word => isWord(previous.piece, word))) {
      return 'block';
    }

    if (token.type === TokenType.IDENTIFIER) {
      const index = this.pieces.indexOf(previous.piece);
      const before = this.pieces.slice(0, index).reverse().find(item => item.token);

      if (isWord(before, 'struct') || isWord(before, 'enum')) {
        return 'decl';
      }
    }

    return 'literal';
  }

  private shouldBreak (piece: Piece, newlines: number, kind: FrameKind | null) {
    const previous = this.last;
    const { type } = piece.token;

    if (!this.line) {
      return true;
    }

    if (this.mustBreak) {
      return true;
    }

    if (type === TokenType.RBRACE && !this.commentSinceToken && previous?.frame === this.top &&
      previous.piece.token.type === TokenType.LBRACE) {
      return false;
    }

    if (type === TokenType.RBRACE && statementFrames.includes(this.top.kind) && this.top.kind !== 'top') {
      return true;
    }

    if (this.pendingBreak) {
      return true;
    }

    if (previous?.piece.token.type === TokenType.RBRACE && previous.ends) {
      if (isWord(piece, 'else') || isWord(piece, 'catch')) {
        return false;
      }

      if (this.startsSomething(piece)) {
        return true;
      }
    }

    if (kind && kind !== 'literal' && kind !== 'decl' && !(previous?.ends)) {
      return false;
    }

    if (isWord(previous?.piece, 'else') || type === TokenType.SEMICOLON || type === TokenType.COMMA) {
      return false;
    }

    return newlines > 0;
  }

  private startsSomething (piece: Piece) {
    const { type, value } = piece.token;

    if (type === TokenType.IDENTIFIER) {
      return value !== 'from';
    }

    return type === TokenType.KEYWORD ||
      type === TokenType.NUMBER ||
      type === TokenType.STRING ||
      type === TokenType.TEMPLATE ||
      type === TokenType.LBRACE ||
      type === TokenType.LBRACKET ||
      type === TokenType.NOT;
  }

  private needsSpace (piece: Piece, role: Role) {
    const previous = this.last;

    if (this.commentSinceToken || !previous) {
      return !tightBefore.includes(piece.token.type);
    }

    const wanted = this.wantsSpace(previous, piece, role);

    return wanted || this.wouldMerge(previous.piece, piece);
  }

  private wantsSpace (previous: Written, piece: Piece, role: Role) {
    const before = previous.piece.token.type;
    const type = piece.token.type;

    if (tightBefore.includes(type) || tightAfter.includes(before)) {
      return false;
    }

    if (previous.role === 'unary' || previous.role === 'generic-open') {
      return false;
    }

    if (tightRoles.includes(role)) {
      return false;
    }

    const callable = before === TokenType.IDENTIFIER ||
      before === TokenType.RPAREN ||
      before === TokenType.RBRACKET ||
      previous.role === 'property';

    if (type === TokenType.LPAREN) {
      return !callable && !isWord(previous.piece, 'function') && !isWord(previous.piece, 'function*');
    }

    if (type === TokenType.LBRACKET) {
      return !callable &&
        before !== TokenType.STRING &&
        before !== TokenType.TEMPLATE &&
        previous.role !== 'generic-close';
    }

    if (before === TokenType.LBRACE && type === TokenType.RBRACE) {
      return false;
    }

    return true;
  }

  // would gluing these two together change how they tokenize
  private wouldMerge (previous: Piece, next: Piece) {
    const left = previous.text;
    const right = next.text;

    if (/\w$/.test(left) && /^\w/.test(right)) {
      return true;
    }

    if (previous.token.type === TokenType.NUMBER && right.startsWith('.')) {
      return true;
    }

    if (previous.token.type === TokenType.DOT && /^\d/.test(right)) {
      return true;
    }

    return glued.includes(left.at(-1) + right[0]);
  }

  private newLine (piece: Piece, newlines: number) {
    const hadLine = this.line !== '' || this.lines.length > 0;
    this.flush();

    const opener = this.last?.frame === this.top &&
      this.last.piece.token.type !== TokenType.RBRACE &&
      !this.commentSinceToken;
    const closer = !!piece.token && closers.includes(piece.token.type);

    if (hadLine && newlines > 1 && !opener && !closer) {
      this.lines.push('');
    }

    this.lineIndent = this.indentFor(piece, closer);
  }

  private indentFor (piece: Piece, closer: boolean) {
    const top = this.top;

    if (closer) {
      return top.indent;
    }

    let indent = top.kind === 'top' ? 0 : top.indent + 1;
    const label = isWord(piece, 'case') || isWord(piece, 'default');

    if (top.kind === 'switch' && top.caseOpen && !label) {
      indent++;
    }

    // a statement that spills onto more lines gets nudged in
    if (statementFrames.includes(top.kind) && this.last && !this.last.ends) {
      indent++;
    }

    return indent;
  }

  private flush () {
    if (this.line) {
      this.lines.push(indentUnit.repeat(this.lineIndent) + this.line);
    }

    this.line = '';
  }

  private verify (pieces: Piece[], result: string) {
    const after = new SourceTokenizer().read(result);
    const describe = (piece: Piece) => piece.comment ? piece.text : `${piece.token.type} ${piece.text}`;
    const expected = pieces.map(describe);
    const actual = after.map(describe);

    const same = expected.length === actual.length &&
      expected.every((item, index) => item === actual[index]);

    if (!same) {
      throw new Error('Formatting would change this code, so it was left alone. Please report this.');
    }
  }
}

export function format (source: string) {
  return new Formatter().format(source);
}
