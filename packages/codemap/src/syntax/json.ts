import ts from "typescript"

/** JSON as tools write it: comments and trailing commas included. */
export function parseJson(
  text: string | undefined
): Record<string, unknown> | null {
  if (text === undefined) return null
  const { config } = ts.parseConfigFileTextToJson("x.json", text)
  return config && typeof config === "object" ? config : null
}
