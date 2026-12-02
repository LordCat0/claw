import type * as PrismNamespace from "prismjs";

export default function prismIncludeLanguages(
  Prism: typeof PrismNamespace,
): void {
  Prism.languages.claw = {
    comment: [
      {
        pattern: /\/\*[\s\S]*?\*\//,
        greedy: true,
      },
      {
        pattern: /\/\/.*/,
        greedy: true,
      },
    ],
    string: [
      {
        pattern: /"(?:\\.|[^"\\\r\n])*(?:"|$)/,
        greedy: true,
      },
      {
        pattern: /'(?:\\.|[^'\\\r\n])*(?:'|$)/,
        greedy: true,
      },
    ],
    "class-name": {
      pattern: /(\b(?:type|enum|struct)\s+)[a-zA-Z_]\w*/,
      lookbehind: true,
    },
    type: [
      {
        pattern: /(:\s*)[a-zA-Z_]\w*/,
        lookbehind: true,
        alias: "class-name",
      },
      {
        pattern: /(\btype\s+[a-zA-Z_]\w*\s*=\s*)[a-zA-Z_]\w*/,
        lookbehind: true,
        greedy: true,
        alias: "class-name",
      },
      {
        pattern: /(\|\s*)[a-zA-Z_]\w*/,
        lookbehind: true,
        alias: "class-name",
      },
      {
        pattern: /(->\s*)[a-zA-Z_]\w*/,
        lookbehind: true,
        alias: "class-name",
      },
    ],
    keyword: [
      /\b(?:const|var|list|enum|struct|type|function)\b/,
      /\b(?:if|else|while|for|repeat|switch|case|default)\b/,
      /\b(?:return|break|continue|try|catch|throw)\b/,
      /\b(?:import|export|from)\b/,
    ],
    function: [
      {
        pattern: /(\bfunction(?:\s*\*)?\s+)[a-zA-Z_]\w*/,
        lookbehind: true,
        greedy: true,
      },
      {
        pattern:
          /(\bvar\s+)[a-zA-Z_]\w*(?=\s*=\s*function\b)/,
        lookbehind: true,
        greedy: true,
      },
      /\b[a-zA-Z_]\w*(?=\s*\()/,
    ],
    boolean: /\b(?:false|true)\b/,
    number: /(?:\b\d+(?:\.\d*)?|\B\.\d+)/,
    operator:
      /==|!=|<=|>=|[+*/%-]=|&&|\|\||\+\+|--|[=<>!+*/%?:|\-]/,
    punctuation: /[.,;()[\]{}]/,
    variable: /\b[a-zA-Z_]\w*\b/,
  };
}
