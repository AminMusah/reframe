/** Where in the project something is proven. Lines are 1-based. */
export type Evidence = { file: string; line: number }

export type NodeKind =
  | "app" // something that runs
  | "package" // shared code, shown inside the apps that use it
  | "folder"
  | "file"
  | "database"
  | "table"
  | "storage"
  | "service"

export type Field = { name: string; type: string }

export type MapNode = {
  id: string
  kind: NodeKind
  name: string
  /** "Next.js", "PostgreSQL" — what it is built on. */
  tech?: string
  parent?: string
  /** Services of one category are shown together once there are three. */
  category?: string
  /** The scanner found it but cannot say what it is. */
  unknown?: boolean
  /** In the code, but nothing that runs reaches it. */
  unused?: boolean
  route?: string
  fields?: Field[]
  /** Names only; values are never read. */
  env?: string[]
  evidence: Evidence[]
}

export type MapEdge = {
  from: string
  to: string
  /**
   * "uses" joins an app to what it reaches at run time; "code" joins a file to
   * what that file itself touches; "ref" joins tables.
   */
  kind: "uses" | "code" | "ref"
  /** It connects to one of several things; the code does not say which. */
  unknown?: boolean
  /** Function or column names carried by the connection. */
  names?: string[]
  evidence: Evidence[]
}

export type ArchMap = {
  name: string
  nodes: MapNode[]
  edges: MapEdge[]
  /** app id → shared packages its running code reaches. */
  packages: Record<string, string[]>
  /** Files that do not parse right now; their last good version is shown. */
  broken: string[]
  /** Things worth saying out loud, e.g. a schema the scanner could not follow. */
  notes: string[]
}

export const edgeKey = (e: Pick<MapEdge, "from" | "to" | "kind">) =>
  `${e.kind}|${e.from}|${e.to}`
