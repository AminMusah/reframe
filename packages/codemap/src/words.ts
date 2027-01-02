/** How frameworks turn a class name into a table name. */
export const snake = (name: string) =>
  name
    .replace(/([a-z\d])([A-Z])|([A-Z])([A-Z][a-z])/g, "$1$3_$2$4")
    .toLowerCase()

/** Hibernate's rule: `URLShortener` stays one word, and so does `OrderX`. */
export const snakeJava = (name: string) =>
  name.replace(/(?<=[a-z\d])[A-Z](?=[a-z\d])/g, "_$&").toLowerCase()

/** Doctrine's: `OAuth2Client` is oauth2_client. */
export const snakeDoctrine = (name: string) =>
  name.replace(/(?<=[a-z\d])[A-Z]/g, "_$&").toLowerCase()

/** `OrderItem`, `order_items` and `shop.order_item` are one table. */
export const alike = (name: string) =>
  name
    .split(".")
    .at(-1)!
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "")
    .replace(/ies$/, "y")
    .replace(/(ss|x|ch|sh)es$/, "$1")
    .replace(/(?<!s)s$/, "")

const SAME =
  /(equipment|information|rice|money|species|series|fish|sheep|news|data|metadata|feedback)$/
const ODD: [RegExp, string][] = [
  [/person$/, "people"],
  [/child$/, "children"],
  [/(?<!hu)man$/, "men"],
  [/mouse$/, "mice"],
  [/quiz$/, "quizzes"],
  [/(matr|vert|ind)(ix|ex)$/, "$1ices"],
  [/(alias|status|virus|bus)$/, "$1es"],
  [/(buffal|tomat|potat|her)o$/, "$1oes"],
  [/([^f])fe$|([lr])f$/, "$1$2ves"],
  [/sis$/, "ses"],
  [/([^aeiouy]|qu)y$/, "$1ies"],
  [/(x|ch|ss|sh|z)$/, "$1es"],
  [/s$/, "s"],
  [/$/, "s"],
]

export function plural(word: string): string {
  if (SAME.test(word)) return word
  const [re, to] = ODD.find(([re]) => re.test(word))!
  return word.replace(re, to)
}
