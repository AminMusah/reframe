import { defineConfig, globalIgnores } from "eslint/config"
import nextVitals from "eslint-config-next/core-web-vitals"
import nextTs from "eslint-config-next/typescript"

// What a model answers in goes through answerAs(), so the test sees every format.
const answerFormats = {
  imports: {
    name: "ai",
    importNames: ["Output", "generateObject", "streamObject"],
    message:
      "Providers refuse different formats. Make this one with answerAs(name, schema) from lib/llm/portable.ts, at the top of the file, and pass it as `output`; portable.test.ts then checks it.",
  },
  syntax: {
    selector: ":function CallExpression[callee.name='answerAs']",
    message:
      "Call answerAs() at the top of the file, not inside a function: lib/llm/portable.test.ts only sees the formats that exist once the file is loaded.",
  },
}

// Going to another page has one owner; see lib/navigation.ts.
const navigation = {
  name: "next/navigation",
  importNames: ["useRouter", "redirect"],
  message:
    'Going to another page has one owner: useNavigation() in hooks/use-navigation.ts. On the static export a plain replace("/") leaves the page blank. Add a way to go there in lib/navigation.ts.',
}

// view, protocol and types are all of the scanner that the browser gets.
const scanner = {
  regex: "packages/codemap(?!/src/(view|protocol|types)$)",
  message:
    "This brings the TypeScript compiler into the browser. The app reads the map through packages/codemap/src/view, protocol and types; move what you need there.",
}

/** The same for `import()`, also of a name in backticks or put together. */
const scannerLater = ["source.value", "source.quasis.0.value.raw"].map(
  (written) => ({
    selector: `ImportExpression[${written}=/packages.codemap(?!.src.(view|protocol|types)$)/]`,
    message: scanner.message,
  })
)

const leaving = {
  selector:
    "CallExpression[callee.property.name=/^(assign|replace|reload)$/][callee.object.name='location'], CallExpression[callee.property.name=/^(assign|replace|reload)$/][callee.object.property.name='location'], AssignmentExpression[left.object.name='location'], AssignmentExpression[left.object.property.name='location'], AssignmentExpression[left.property.name='location'], AssignmentExpression[left.name='location'], CallExpression[callee.property.name='pushState']",
  message:
    'Leaving the page has one owner: leaveTo() in lib/leave.ts. It keeps the "Leave site?" prompt away and forgets the old session.',
}

const browserOnly =
  "The browser loads this file, so it may use only view, protocol and types. Anything else can bring the TypeScript compiler along."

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
  // One owner for going somewhere else; see lib/navigation.ts.
  {
    files: [
      "app/**/*.{ts,tsx}",
      "components/**/*.{ts,tsx}",
      "hooks/**/*.{ts,tsx}",
      "lib/**/*.{ts,tsx}",
    ],
    ignores: ["hooks/use-navigation.ts", "lib/leave.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [navigation, answerFormats.imports],
          patterns: [scanner],
        },
      ],
      "no-restricted-syntax": [
        "error",
        leaving,
        answerFormats.syntax,
        ...scannerLater,
      ],
    },
  },
  // Tests do not reach the browser, so they may run the scanner itself.
  {
    files: ["{app,components,hooks,lib}/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [navigation, answerFormats.imports] },
      ],
      "no-restricted-syntax": ["error", leaving, answerFormats.syntax],
    },
  },
  // What the interviewer can say is defined in lib/llm/turn.ts.
  {
    files: ["convex/**/*.ts"],
    ignores: ["convex/_generated/**"],
    rules: {
      "no-restricted-imports": ["error", { paths: [answerFormats.imports] }],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.object.name='v'][callee.property.name='object'] Property[key.name=/^(op|kind)$/] > CallExpression[callee.property.name='literal']",
          message:
            "This is a second copy of what the interviewer can say, and the two drift apart. Define it in lib/llm/turn.ts and derive the validator with zodToConvex() as convex/schema.ts does.",
        },
        {
          selector:
            ":not(FunctionDeclaration[id.name='deleteFile'] *) > MemberExpression[object.property.name='storage'][property.name='delete']",
          message:
            "Files have one way to go: deleteFile() in convex/helpers.ts. It keeps a file that any drawing or interview uses.",
        },
        answerFormats.syntax,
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
    files: ["packages/codemap/src/{view,protocol,types}.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?!\\./(view|protocol|types)$)",
              message: browserOnly,
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ImportExpression:not([source.value=/^\\.\\u002F(view|protocol|types)$/])",
          message: browserOnly,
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
