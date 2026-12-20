import { StreamLanguage, type StreamParser, type StringStream } from '@codemirror/language';
import { tags, type Tag } from '@lezer/highlight';

// turns the vscode grammar into something codemirror can read, one line at a time

interface Captures {
  [group: string]: {
    name: string;
  };
}

interface GrammarRule {
  include?: string;
  match?: string;
  begin?: string;
  end?: string;
  name?: string;
  captures?: Captures;
  beginCaptures?: Captures;
  endCaptures?: Captures;
  patterns?: GrammarRule[];
}

export interface Grammar {
  name: string;
  patterns: GrammarRule[];
  repository: Record<string, GrammarRule>;
}

interface Rule {
  pattern: RegExp;
  name?: string;
  captures?: Captures;
  block?: Block;
}

interface Block {
  name?: string;
  end: RegExp;
  endCaptures?: Captures;
  rules: Rule[];
}

interface Piece {
  end: number;
  token: string | null;
}

interface State {
  blocks: Block[];
  pieces: Piece[];
}

// most specific scopes go first so they win
const scopes: [string, string][] = [
  ['comment', 'comment'],
  ['constant.character.escape', 'escape'],
  ['string', 'string'],
  ['entity.name.function', 'function'],
  ['entity.name.type', 'typeName'],
  ['storage.type', 'definitionKeyword'],
  ['keyword.control', 'controlKeyword'],
  ['keyword.operator', 'operator'],
  ['keyword.generator', 'operator'],
  ['constant.numeric', 'number'],
  ['constant.language.boolean', 'bool'],
  ['variable.parameter', 'parameter'],
  ['variable.other.property', 'propertyName'],
  ['variable.other.readwrite', 'variableName'],
  ['punctuation', 'punctuation']
];

export const tokenTable: Record<string, Tag> = {
  comment: tags.comment,
  escape: tags.escape,
  string: tags.string,
  function: tags.function(tags.variableName),
  typeName: tags.typeName,
  definitionKeyword: tags.definitionKeyword,
  controlKeyword: tags.controlKeyword,
  operator: tags.operator,
  number: tags.number,
  bool: tags.bool,
  parameter: tags.local(tags.variableName),
  propertyName: tags.propertyName,
  variableName: tags.variableName,
  punctuation: tags.punctuation
};

/**
 * picks the token name for a textmate scope.
 * @param scope - space separated scope names.
 * @returns the token name, or null for plain text.
 */
function tokenFor (scope: string | undefined) {
  if (!scope) {
    return null;
  }

  return scopes.find(([prefix]) => scope.includes(prefix))?.[1] ?? null;
}

/**
 * builds a sticky regex that also tells us where each group landed.
 * @param source - pattern from the grammar.
 * @returns the compiled regex.
 */
function sticky (source: string) {
  return new RegExp(source, 'yd');
}

class GrammarReader {
  private repository: Record<string, GrammarRule>;

  constructor (grammar: Grammar) {
    this.repository = grammar.repository;
  }

  /**
   * flattens includes and compiles every rule in a list.
   * @param rules - rules from the grammar.
   * @returns the compiled rules.
   */
  read (rules: GrammarRule[]): Rule[] {
    return rules.flatMap(rule => {
      if (rule.include) {
        const target = this.repository[rule.include.slice(1)];

        if (!target) {
          return [];
        }

        // a repository entry is either a real rule or just a bag of patterns
        const isRule = target.begin || target.match;

        return this.read(isRule ? [target] : target.patterns ?? []);
      }

      if (rule.begin) {
        return [{
          pattern: sticky(rule.begin),
          name: rule.name,
          captures: rule.beginCaptures ?? rule.captures,
          block: {
            name: rule.name,
            end: sticky(rule.end),
            endCaptures: rule.endCaptures ?? rule.captures,
            rules: this.read(rule.patterns ?? [])
          }
        }];
      }

      return [{
        pattern: sticky(rule.match),
        name: rule.name,
        captures: rule.captures
      }];
    });
  }
}

/**
 * splits a match into styled pieces, one per capture group.
 * @param match - regex match with indices.
 * @param name - scope for the whole match.
 * @param captures - scopes for each group.
 * @returns pieces in order, covering the whole match.
 */
function split (match: RegExpExecArray, name: string | undefined, captures?: Captures) {
  const start = match.index;
  const end = start + match[0].length;
  const outer = tokenFor(name);
  const pieces: Piece[] = [];
  let cursor = start;

  const groups = Object.keys(captures ?? {})
    .map(Number)
    .filter(group => group > 0 && match.indices[group])
    .sort((a, b) => match.indices[a][0] - match.indices[b][0]);

  for (const group of groups) {
    const [from, to] = match.indices[group];

    if (from < cursor || from === to) {
      continue;
    }

    if (from > cursor) {
      pieces.push({
        end: from,
        token: outer
      });
    }

    pieces.push({
      end: to,
      token: tokenFor(captures[group].name) ?? outer
    });
    cursor = to;
  }

  if (cursor < end) {
    pieces.push({
      end,
      token: captures?.[0] ? tokenFor(captures[0].name) : outer
    });
  }

  return pieces;
}

/**
 * runs a sticky regex at a position.
 * @param pattern - sticky regex.
 * @param text - line text.
 * @param position - where to look.
 * @returns the match, or null.
 */
function matchAt (pattern: RegExp, text: string, position: number) {
  pattern.lastIndex = position;

  return pattern.exec(text);
}

/**
 * hands out the next queued piece of a match.
 * @param stream - codemirror's line reader.
 * @param state - tokenizer state.
 * @returns the piece's token.
 */
function nextPiece (stream: StringStream, state: State) {
  const piece = state.pieces.shift();
  stream.pos = piece.end;

  return piece.token;
}

/**
 * makes a codemirror language from a textmate grammar.
 * @param grammar - parsed tmLanguage json.
 * @returns the stream language.
 */
export function textMateLanguage (grammar: Grammar) {
  const top = new GrammarReader(grammar).read(grammar.patterns);

  // close blocks that end at the end of a line, like line comments
  const closeAtLineEnd = (stream: StringStream, state: State) => {
    const block = state.blocks.at(-1);

    if (block && stream.eol() && !state.pieces.length) {
      const match = matchAt(block.end, stream.string, stream.pos);

      if (match && match[0] === '') {
        state.blocks.pop();
      }
    }
  };

  const step = (stream: StringStream, state: State): string | null => {
    if (state.pieces.length) {
      return nextPiece(stream, state);
    }

    const block = state.blocks.at(-1);
    const text = stream.string;

    if (block) {
      const end = matchAt(block.end, text, stream.pos);

      if (end) {
        state.blocks.pop();

        if (end[0] === '') {
          return step(stream, state);
        }

        state.pieces = split(end, block.name, block.endCaptures);

        return nextPiece(stream, state);
      }
    }

    for (const rule of block?.rules ?? top) {
      const match = matchAt(rule.pattern, text, stream.pos);

      if (!match || match[0] === '') {
        continue;
      }

      state.pieces = split(match, rule.name, rule.captures);

      if (rule.block) {
        state.blocks.push(rule.block);
      }

      return nextPiece(stream, state);
    }

    stream.next();

    return tokenFor(block?.name);
  };

  const parser: StreamParser<State> = {
    name: grammar.name.toLowerCase(),
    startState: () => ({
      blocks: [],
      pieces: []
    }),
    copyState: state => ({
      blocks: [...state.blocks],
      pieces: state.pieces.map(piece => ({ ...piece }))
    }),
    token (stream, state) {
      if (!state.blocks.length && !state.pieces.length && stream.eatSpace()) {
        return null;
      }

      const token = step(stream, state);
      closeAtLineEnd(stream, state);

      return token;
    },
    tokenTable,
    languageData: {
      commentTokens: {
        line: '//',
        block: {
          open: '/*',
          close: '*/'
        }
      }
    }
  };

  return StreamLanguage.define(parser);
}
