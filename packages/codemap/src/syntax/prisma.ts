/** A `.prisma` file: the database it is for, and its models. */
export type PrismaFile = {
  provider: { name: string; line: number } | null
  models: PrismaModel[]
}
export type PrismaModel = {
  name: string
  /** `@@map("orders")` */
  table?: string
  line: number
  fields: { name: string; type: string }[]
  /** `author User @relation(fields: [authorId])` */
  refs: { to: string; field: string }[]
}

export function parsePrisma(text: string): PrismaFile {
  const out: PrismaFile = { provider: null, models: [] }
  let block: { kind: string; model: PrismaModel | null } | null = null
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\/\/.*$/, "").trim()
    const open = /^(\w+)\s+(\w+)\s*\{/.exec(line)
    if (open) {
      const [, kind, name] = open
      const model =
        kind === "model" ? { name, line: i + 1, fields: [], refs: [] } : null
      if (model) out.models.push(model)
      block = { kind, model }
    } else if (line.startsWith("}")) block = null
    else if (block?.kind === "datasource") {
      const provider = /^provider\s*=\s*"(\w+)"/.exec(line)?.[1]
      if (provider) out.provider = { name: provider, line: i + 1 }
    } else if (block?.model) {
      const table = /^@@map\((?:name:\s*)?"([^"]+)"/.exec(line)?.[1]
      if (table) block.model.table = table
      const field = /^(\w+)\s+([\w[\]?]+)/.exec(line)
      if (!field) return
      block.model.fields.push({ name: field[1], type: field[2] })
      const by = /@relation\(.*fields:\s*\[([^\]]+)\]/.exec(line)?.[1]
      const to = field[2].replace(/[[\]?]/g, "")
      if (by) block.model.refs.push({ to, field: by })
    }
  })
  return out
}
