import path from 'node:path';
import * as vscode from 'vscode';
import { format } from '../../compiler/src/formatter.ts';
import { Keyword, TokenType } from '../../compiler/src/types.ts';
import { primitives } from '../../compiler/src/type-checker.ts';
import { Analysis } from './analysis.ts';
import { Imports } from './imports.ts';
import type { Range } from './parser.ts';

const language = 'claw';
const validationDelay = 500;
const identifier = /[a-zA-Z_][a-zA-Z_0-9]*/;
const semanticTokens = new vscode.SemanticTokensLegend(
  ['type', 'keyword', 'enum', 'enumMember', 'property', 'function', 'variable', 'namespace'],
  ['defaultLibrary']
);
const itemKinds = {
  function: vscode.CompletionItemKind.Function,
  variable: vscode.CompletionItemKind.Variable,
  constant: vscode.CompletionItemKind.Constant,
  parameter: vscode.CompletionItemKind.Variable,
  object: vscode.CompletionItemKind.Module,
  import: vscode.CompletionItemKind.Reference,
  type: vscode.CompletionItemKind.TypeParameter,
  enum: vscode.CompletionItemKind.Enum,
  enumMember: vscode.CompletionItemKind.EnumMember
};

type Symbol = NonNullable<ReturnType<Analysis['resolve']>>;

const semanticKinds: Partial<Record<Symbol['kind'], string>> = {
  constant: 'variable',
  object: 'namespace',
  import: 'variable'
};

const errorTokens: Record<string, string> = {
  LBRACE: '{',
  RBRACE: '}',
  LBRACKET: '[',
  RBRACKET: ']',
  LPAREN: '(',
  RPAREN: ')',
  SEMICOLON: ';',
  COMMA: ','
};

function editorRange (document: vscode.TextDocument, { start, end }: Range) {
  return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

function describe (symbol: Symbol) {
  if (symbol.kind === 'function') {
    return `${symbol.name}(${symbol.parameters.join(', ')})`;
  }
  return `${symbol.name} (${symbol.kind})`;
}

function completionItem (symbol: Symbol, detail = describe(symbol)) {
  const item = new vscode.CompletionItem(symbol.name, itemKinds[symbol.kind]);
  item.detail = detail;
  item.documentation = symbol.origin;
  return item;
}

function conciseError (message: string) {
  return message
    .replace(/^Unexpected token \w+ /, 'Unexpected ')
    .replace(/ but got \w+ /, ', got ')
    .replace(/\b(?:LBRACE|RBRACE|LBRACKET|RBRACKET|LPAREN|RPAREN|SEMICOLON|COMMA)\b/g,
      token => `"${errorTokens[token]}"`)
    .replace(' before the end of the file', '')
    .replace('Return statements can only be used', 'Return can only be used')
    .replace('Imports are only allowed', 'Imports must be')
    .replace('Exports are only allowed', 'Exports must be')
    .replace(/\.$/, '');
}

function importSourceAt (document: vscode.TextDocument, offset: number) {
  const before = document.getText().slice(0, offset);
  const statement = before.slice(before.lastIndexOf(';') + 1);
  const match = /\bimport\b[\s\S]*\bfrom\s+(['"])([^'"\r\n]*)$/.exec(statement);
  if (!match) {
    return;
  }
  return {
    prefix: match[2],
    range: editorRange(document, {
      start: offset - match[2].length,
      end: offset
    })
  };
}

function importNamesAt (document: vscode.TextDocument, offset: number) {
  const source = document.getText();
  const before = source.slice(0, offset);
  const statement = before.slice(before.lastIndexOf(';') + 1);
  const open = /\bimport\s+(type\s+)?\{([^{}]*)$/.exec(statement);
  if (!open) {
    return;
  }

  const close = /^[^{};]*\}\s+from\s+(['"])([^'"]+)\1/.exec(source.slice(offset));
  // only the name before `as` comes from the other file
  const names = open[2].split(',')
    .map(name => name.trim().replace(/^type\s+(?!as\b)/, '').split(/\s+as\s/)[0])
    .filter(Boolean);
  const typeOnly = !!open[1] || /(^|,)\s*type\s+\w*$/.test(open[2]);
  const renaming = /\sas\s+\w*$/.test(open[2]);
  if (close) {
    return {
      renaming,
      source: close[2],
      typeOnly,
      names
    };
  }

  const incomplete = /^[^{};]*\}(\s*;)?/.exec(source.slice(offset));
  if (!incomplete) {
    return;
  }
  const brace = offset + incomplete[0].indexOf('}') + 1;
  return {
    renaming,
    typeOnly,
    names,
    tail: editorRange(document, {
      start: brace,
      end: offset + incomplete[0].length
    })
  };
}

export function activate (context: vscode.ExtensionContext) {
  const cache = new WeakMap<vscode.TextDocument, {
    version: number;
    imports: Imports;
    analysis: Promise<Analysis>;
  }>();
  const validationTimers = new WeakMap<vscode.TextDocument, ReturnType<typeof setTimeout>>();
  const diagnostics = vscode.languages.createDiagnosticCollection(language);
  const files = vscode.workspace.createFileSystemWatcher(
    '**/{*.claw,*.js,claw-lock.json,claw_modules,claw_modules/**}'
  );

  function analyze (document: vscode.TextDocument) {
    const cached = cache.get(document);
    if (cached?.version === document.version) {
      return cached.analysis;
    }

    const internal = /\/packages\/compiler\/src\/internal\/\w+\.claw$/.test(document.uri.path);
    const file = document.uri.scheme === 'file' ? document.uri.fsPath : '';
    const source = document.getText();
    const imports = new Imports(source, file);
    const analysis = Analysis.create(source, internal, file, imports, console.error);
    cache.set(document, {
      version: document.version,
      imports,
      analysis
    });
    return analysis;
  }

  async function validate (document: vscode.TextDocument) {
    if (document.languageId !== language) {
      return;
    }

    const pending = analyze(document);
    const { syntax, errors, unreachable } = await pending;
    if (document.isClosed || cache.get(document)?.analysis !== pending ||
        cache.get(document)?.version !== document.version) {
      return;
    }
    const problems = [...syntax.errors, ...errors].map(error => {
      let { start, end } = error;
      if (start === end) {
        end = document.getText().slice(0, end).trimEnd().length;
        start = Math.max(0, end - 1);
      }
      return new vscode.Diagnostic(
        editorRange(document, { start, end }), conciseError(error.message)
      );
    });

    let lastEnd = -1;
    for (const range of unreachable.sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (range.end <= lastEnd) {
        continue;
      }
      const diagnostic = new vscode.Diagnostic(
        editorRange(document, range), 'Unreachable code', vscode.DiagnosticSeverity.Hint
      );
      diagnostic.tags = [vscode.DiagnosticTag.Unnecessary];
      problems.push(diagnostic);
      lastEnd = range.end;
    }

    for (const problem of problems) {
      problem.source = 'Claw';
    }
    diagnostics.set(document.uri, problems);
  }

  function scheduleValidation (document: vscode.TextDocument) {
    clearTimeout(validationTimers.get(document));
    validationTimers.set(document, setTimeout(() => {
      validationTimers.delete(document);
      validate(document);
    }, validationDelay));
  }

  function refreshImports (uri: vscode.Uri, includeChildren = false) {
    if (uri.scheme !== 'file') {
      return;
    }
    const file = uri.fsPath;
    const prefix = file + path.sep;
    Imports.invalidate(file);
    for (const document of vscode.workspace.textDocuments) {
      const tracked = cache.get(document)?.imports.files;
      if (!tracked || document.uri.fsPath === file) {
        continue;
      }
      if (tracked[file] ||
          (includeChildren && Object.keys(tracked).some(dependency => dependency.startsWith(prefix)))) {
        cache.delete(document);
        scheduleValidation(document);
      }
    }
  }

  function symbolAt (analysis: Analysis, offset: number) {
    const { tokens } = analysis.syntax;
    const index = tokens.findIndex(token => token.start <= offset && offset < token.end);
    if (tokens[index]?.type === TokenType.RBRACKET) {
      return;
    }
    return analysis.resolve(index, analysis.symbolsAt(offset));
  }

  context.subscriptions.push(
    diagnostics,
    files,
    files.onDidCreate(uri => refreshImports(uri, true)),
    files.onDidChange(refreshImports),
    files.onDidDelete(uri => refreshImports(uri, true)),
    vscode.workspace.onDidOpenTextDocument(validate),
    vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (document.languageId === language && contentChanges.length) {
        scheduleValidation(document);
      }
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      clearTimeout(validationTimers.get(document));
      validationTimers.delete(document);
      diagnostics.delete(document.uri);
      cache.delete(document);
    }),
    vscode.workspace.onDidSaveTextDocument(document => refreshImports(document.uri)),
    vscode.languages.registerDocumentFormattingEditProvider(language, {
      provideDocumentFormattingEdits (document) {
        const source = document.getText();
        let result: string;
        try {
          result = format(source);
        } catch {
          // broken code gets left alone, the squiggles already explain why
          return [];
        }
        if (result === source) {
          return [];
        }
        const everything = new vscode.Range(document.positionAt(0), document.positionAt(source.length));
        return [vscode.TextEdit.replace(everything, result)];
      }
    }),
    vscode.languages.registerDocumentSemanticTokensProvider(language, {
      async provideDocumentSemanticTokens (document) {
        const analysis = await analyze(document);
        const tokens = new vscode.SemanticTokensBuilder(semanticTokens);
        for (const token of analysis.syntax.tokens) {
          const kind = analysis.types.facts(token).enumToken;
          if (kind) {
            tokens.push(editorRange(document, token), kind);
          }
        }
        for (const token of analysis.structFields) {
          tokens.push(editorRange(document, token), 'property');
        }
        for (const { token, kind } of analysis.importTokens) {
          tokens.push(editorRange(document, token), semanticKinds[kind] || kind);
        }
        for (const token of analysis.syntax.typeTokens) {
          if (analysis.types.facts(token).enumToken ||
              analysis.importTokens.some(imported => imported.token === token)) {
            continue;
          }
          const name = String(token.value);
          if (name === Keyword.type) {
            tokens.push(editorRange(document, token), 'keyword');
          } else {
            const modifiers = primitives.some(type => type === name) ? ['defaultLibrary'] : [];
            tokens.push(editorRange(document, token), 'type', modifiers);
          }
        }
        return tokens.build();
      }
    }, semanticTokens),
    vscode.languages.registerCompletionItemProvider(language, {
      async provideCompletionItems (document, position, _, completionContext) {
        const offset = document.offsetAt(position);
        const sourceContext = importSourceAt(document, offset);
        if (sourceContext) {
          return Imports.sources(document.uri.scheme === 'file' ? document.uri.fsPath : '',
            sourceContext.prefix).map(source => {
            let kind = source.startsWith('.')
              ? vscode.CompletionItemKind.File : vscode.CompletionItemKind.Module;
            if (source.endsWith('/')) {
              kind = vscode.CompletionItemKind.Folder;
            }
            const item = new vscode.CompletionItem(source, kind);
            item.detail = 'Claw import';
            item.range = sourceContext.range;
            return item;
          });
        }

        const importContext = importNamesAt(document, offset);
        // the new name is up to whoever writes it
        if (importContext?.renaming) {
          return [];
        }
        if (!importContext && completionContext.triggerCharacter === '{') {
          return [];
        }

        const analysis = await analyze(document);
        const { ignored, tokens } = analysis.syntax;
        if (ignored.some(range => range.start < offset && offset <= range.end)) {
          return [];
        }

        const word = document.getWordRangeAtPosition(position, identifier);
        if (importContext?.source) {
          const current = word ? document.getText(word) : '';
          return Object.values(analysis.importSymbols(importContext.source))
            .filter(symbol => symbol.name === current || !importContext.names.includes(symbol.name))
            .filter(symbol => !importContext.typeOnly || ['type', 'enum'].includes(symbol.kind))
            .map(symbol => completionItem(symbol));
        }

        const visible = analysis.symbolsAt(offset);
        if (!importContext) {
          const wordStart = word ? document.offsetAt(word.start) : offset;
          const previous = tokens.findLastIndex(token =>
            token.start < wordStart && token.end <= wordStart
          );
          if (tokens[previous]?.type === TokenType.DOT) {
            const members = analysis.resolve(previous - 1, visible)?.members;
            return Object.values(members || {}).map(symbol => completionItem(symbol));
          }
          return [
            ...Object.values(visible).map(symbol => completionItem(symbol)),
            ...Object.values(Keyword).map(keyword =>
              new vscode.CompletionItem(keyword, vscode.CompletionItemKind.Keyword)
            )
          ];
        }
        if (document.uri.scheme !== 'file') {
          return [];
        }

        const items: vscode.CompletionItem[] = [];
        for (const source of Imports.sources(document.uri.fsPath)) {
          if (source.endsWith('/')) {
            continue;
          }
          for (const symbol of Object.values(analysis.importSymbols(source))) {
            if (Object.hasOwn(visible, symbol.name) ||
                importContext.names.includes(symbol.name) ||
                (importContext.typeOnly && !['type', 'enum'].includes(symbol.kind))) {
              continue;
            }
            const item = completionItem(symbol, `${describe(symbol)} from '${source}'`);
            item.sortText = '1';
            item.additionalTextEdits = [vscode.TextEdit.replace(importContext.tail, ` from '${source}';`)];
            items.push(item);
          }
        }
        return items;
      }
    }, '.', '/', "'", '"', '{', ','),
    vscode.languages.registerHoverProvider(language, {
      async provideHover (document, position) {
        const analysis = await analyze(document);
        const offset = document.offsetAt(position);
        const token = analysis.syntax.tokens.find(token => token.start <= offset && offset < token.end);
        const type = token && analysis.types.facts(token).hover;
        const symbol = symbolAt(analysis, offset);
        if (type || symbol) {
          const signature = type ? `${token.value}: ${analysis.types.describe(type)}` : describe(symbol);
          const contents = new vscode.MarkdownString().appendCodeblock(signature, 'typescript');
          if (symbol?.origin) {
            contents.appendText(symbol.origin);
          }
          return new vscode.Hover(contents, token && editorRange(document, token));
        }
      }
    }),
    vscode.languages.registerDefinitionProvider(language, {
      async provideDefinition (document, position) {
        const analysis = await analyze(document);
        const offset = document.offsetAt(position);
        const symbol = symbolAt(analysis, offset);
        const definition = analysis.definitionAt(offset) || symbol?.definition;
        if (definition) {
          const uri = vscode.Uri.file(definition.file);
          const target = await vscode.workspace.openTextDocument(uri);
          return new vscode.Location(uri, editorRange(target, definition.range));
        }
        if (symbol?.declaration) {
          return new vscode.Location(document.uri, editorRange(document, symbol.declaration));
        }
      }
    }),
    vscode.languages.registerSignatureHelpProvider(language, {
      async provideSignatureHelp (document, position) {
        const analysis = await analyze(document);
        const offset = document.offsetAt(position);
        const { tokens } = analysis.syntax;
        const symbols = analysis.symbolsAt(offset);
        const frames: { close: TokenType; argument: number; callee?: Symbol }[] = [];

        for (const [index, token] of tokens.entries()) {
          if (token.start >= offset) {
            break;
          }

          const frame = frames.at(-1);
          switch (token.type) {
            case TokenType.LPAREN:
              frames.push({
                close: TokenType.RPAREN,
                argument: 0,
                callee: analysis.resolve(index - 1, symbols)
              });
              break;
            case TokenType.LBRACE:
              frames.push({
                close: TokenType.RBRACE,
                argument: 0
              });
              break;
            case TokenType.LBRACKET:
              frames.push({
                close: TokenType.RBRACKET,
                argument: 0
              });
              break;
            case TokenType.TEMPLATE:
              for (const _ of token.template.expressions) {
                frames.push({
                  close: TokenType.EOF,
                  argument: 0
                });
              }
              break;
            case TokenType.EOF: {
              const part = frames.findLastIndex(({ close }) => close === TokenType.EOF);
              if (part !== -1) {
                frames.length = part;
              }
              break;
            }
            case TokenType.COMMA:
              if (frame) {
                frame.argument++;
              }
              break;
            default:
              if (frame?.close === token.type) {
                frames.pop();
              }
          }
        }

        const call = frames.findLast(frame => frame.callee?.kind === 'function');
        if (call) {
          const { callee, argument } = call;
          const signature = new vscode.SignatureInformation(describe(callee), callee.origin);
          signature.parameters = callee.parameters.map(parameter => new vscode.ParameterInformation(parameter));
          return {
            signatures: [signature],
            activeSignature: 0,
            activeParameter: Math.max(0, Math.min(argument, signature.parameters.length - 1))
          };
        }
      }
    }, '(', ',')
  );

  vscode.workspace.textDocuments.forEach(validate);
}
