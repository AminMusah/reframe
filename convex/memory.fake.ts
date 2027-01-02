import type { Doc } from "./_generated/dataModel"

type Row = Partial<Doc<"projects">> & Record<string, unknown>
type Args = Record<string, unknown>

/**
 * As much of a Convex deployment as the functions that store drawings and
 * interviews use, in memory, so tests run the real handlers. Calls run one
 * after another, which is what Convex promises for mutations that touch the
 * same rows.
 */
export function memoryConvex() {
  const tables = new Map<string, Map<string, Row>>()
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, new Map())
    return tables.get(name)!
  }
  const tableWith = (id: string) =>
    [...tables.values()].find((rows) => rows.has(id))
  const projects = table("projects")
  const files = new Map<string, string>()
  let ids = 0
  const ctx = {
    db: {
      get: async (id: string) => tableWith(id)?.get(id) ?? null,
      system: {
        get: async (_: string, id: string) =>
          files.has(id) ? { _id: id } : null,
      },
      insert: async (name: string, row: Row) => {
        const _id = `${name[0]}${++ids}`
        table(name).set(_id, { ...row, _id } as Row)
        return _id
      },
      patch: async (id: string, change: Row) => {
        const rows = tableWith(id)!
        rows.set(id, { ...rows.get(id), ...change })
      },
      delete: async (id: string) => void tableWith(id)!.delete(id),
      query: (name: string) => ({
        collect: async () => [...table(name).values()],
        withIndex: (_: string, where: (q: unknown) => unknown) => {
          const is: [string, unknown][] = []
          const q = {
            eq: (field: string, value: unknown) => (is.push([field, value]), q),
          }
          where(q)
          const rows = () =>
            [...table(name).values()].filter((row) =>
              is.every(([field, value]) => row[field] === value)
            )
          return {
            collect: async () => rows(),
            take: async (n: number) => rows().slice(0, n),
          }
        },
      }),
    },
    storage: {
      getUrl: async (id: string) => id,
      delete: async (id: string) => {
        if (!files.delete(id)) throw new Error("storage ID not found")
      },
    },
  }
  let last: Promise<unknown> = Promise.resolve()
  return {
    ctx,
    projects,
    interviews: table("interviews"),
    table,
    files,
    store: (content: string) => {
      const id = `f${++ids}`
      files.set(id, content)
      return id
    },
    run: <Result>(fn: unknown, args: Args): Promise<Result> => {
      const { _handler } = fn as {
        _handler: (c: typeof ctx, args: Args) => Promise<Result>
      }
      const result = last.then(() => _handler(ctx, args))
      last = result.catch(() => {})
      return result
    },
  }
}
