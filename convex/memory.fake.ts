import type { Doc } from "./_generated/dataModel"

type Row = Partial<Doc<"projects">> & Record<string, unknown>
type Args = Record<string, unknown>

/**
 * As much of a Convex deployment as the functions in projects.ts use, in
 * memory, so tests run the real handlers. Calls run one after another, which
 * is what Convex promises for mutations that touch the same rows.
 */
export function memoryConvex() {
  const projects = new Map<string, Row>()
  const files = new Map<string, string>()
  let ids = 0
  const ctx = {
    db: {
      get: async (id: string) => projects.get(id) ?? null,
      system: {
        get: async (_: string, id: string) =>
          files.has(id) ? { _id: id } : null,
      },
      insert: async (_: string, row: Row) => {
        const _id = `p${++ids}`
        projects.set(_id, { ...row, _id } as Row)
        return _id
      },
      patch: async (id: string, change: Row) => {
        projects.set(id, { ...projects.get(id), ...change })
      },
      query: () => ({
        withIndex: (_: string, where: (q: unknown) => unknown) => {
          let owner: unknown
          where({ eq: (_: string, value: unknown) => (owner = value) })
          const rows = () =>
            [...projects.values()].filter((p) => p.ownerId === owner)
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
    projects,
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
