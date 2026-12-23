import { sourceOf } from '../ast.ts';
import { NodeType, type Statement, type Token } from '../types.ts';

interface Body<S> {
  parent?: S;
  body?: Statement[];
}

/**
 * finds the statement that gives a name its value, for names used before it runs.
 * @param name - name that could not be found yet.
 * @param scope - scope the name was used in.
 * @returns the statement and the scope it belongs to, or undefined.
 */
export function findDeclaration<S extends Body<S>> (name: string, scope: S) {
  for (; scope; scope = scope.parent) {
    const statement = scope.body?.find(node => {
      switch (node.type) {
        case NodeType.VarDeclaration:
        case NodeType.FunctionDeclaration:
        case NodeType.EnumDeclaration:
          return node.name === name;
        case NodeType.ImportStatement:
          return node.names.includes(name);
      }
    });

    if (statement) {
      return {
        statement,
        scope
      };
    }
  }
}

/**
 * says where a name is declared, unless it is being used in its own declaration.
 * @param statement - statement declaring the name.
 * @param use - where the name was needed.
 * @returns the end of an error message, or undefined.
 */
export function declaredLater (statement: Statement, use: Token) {
  const { line, col } = sourceOf(statement).location;

  if (line > use.line || (line === use.line && col > use.col)) {
    const verb = statement.type === NodeType.ImportStatement ? 'imported' : 'declared';

    return `is ${verb} further down, on line ${line}.`;
  }
}
