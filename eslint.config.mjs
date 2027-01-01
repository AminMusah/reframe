import { defineConfig, globalIgnores } from "eslint/config"
import nextVitals from "eslint-config-next/core-web-vitals"
import nextTs from "eslint-config-next/typescript"

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // `{ node, ...props }` is how a prop is kept off a DOM element.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { ignoreRestSiblings: true },
      ],
    },
  },
  // The scanner: only `syntax/` knows how a language is written down.
  {
    files: ["packages/codemap/src/**/*.ts"],
    ignores: ["packages/codemap/src/syntax/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^typescript$|tree-sitter",
              message:
                "Reading syntax here means every new spelling needs a fix here. Turn it into a Value in packages/codemap/src/syntax/ and ask the Linker (link.ts) about that.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/codemap/src/libraries/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex:
                "^typescript$|tree-sitter|syntax/(?!value$)|/(scan|resolve|gaps)$",
              message:
                "A library file sees only Values (syntax/value.ts) and the Linker (link.ts). If something cannot be told from those, teach the Value or the Linker, so every library gets it.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "LogicalExpression[operator=/^(\\|\\||\\?\\?)$/][right.type='ArrayExpression'][right.elements.length=0], ConditionalExpression[test.type='Identifier'][consequent.type='Identifier'][alternate.type='ArrayExpression'][alternate.elements.length=0]",
          message:
            'An empty list says "there are none". When something could not be read, return `fields: null` or `{ unreadable: … }` (libraries/library.ts), so the map can say so.',
        },
        {
          selector:
            "CallExpression[callee.property.name=/^(test|exec|match|includes|startsWith|endsWith)$/] CallExpression[callee.name=/^(show|clip)$/], BinaryExpression[operator=/^[!=]==?$/] > CallExpression[callee.name=/^(show|clip)$/], SwitchStatement > CallExpression.discriminant[callee.name=/^(show|clip)$/]",
          message:
            "show() is for the screen. Decide by the shape of the Value or by link.origin(), not by how the code happens to be written.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Convex codegen output.
    "convex/_generated/**",
  ]),
])

export default eslintConfig
