import type { DATABASES } from "./catalog"

type Engine = keyof typeof DATABASES

/**
 * What is different per language outside its syntax: where a project lists its
 * packages, which of those is a framework, and which one talks to a database.
 * JavaScript's own is older and lives in catalog.ts and resolve.ts.
 */
export type Ecosystem = {
  name: string
  code: RegExp
  /** The packages a file lists, or null when it is not such a file. */
  packages: (path: string, text: string) => string[] | null
  /** Most telling first: [package, name, what it makes the program]. */
  frameworks: [RegExp, string, string][]
  /** Installed package → the engine it is a driver for. */
  drivers: [RegExp, Engine][]
  /** Imported module and name → the database it connects to. */
  clients: [RegExp, Engine][]
  /** Imported module → the package in catalog.ts for the same service. */
  services: [RegExp, string][]
  /** Libraries that define tables in a way nothing here reads yet. */
  stores: [RegExp, string][]
}

const normal = (name: string) => name.toLowerCase().replace(/[._]+/g, "-")

/** Names in `name>=1.2`, one per line or per string. */
const requirement = (line: string) =>
  /^\s*([A-Za-z\d][\w.-]*)/.exec(line.replace(/#.*$/, ""))?.[1]

function pythonPackages(path: string, text: string): string[] | null {
  const file = path.slice(path.lastIndexOf("/") + 1)
  const all = (found: (string | undefined)[]) =>
    found.filter((x) => x !== undefined).map(normal)
  if (
    /^requirements.*\.txt$/.test(file) ||
    /(^|\/)requirements\/[^/]+\.txt$/.test(path)
  ) {
    return all(text.split("\n").map(requirement))
  }
  if (file === "pyproject.toml" || file === "Pipfile") {
    const out: (string | undefined)[] = []
    let section = ""
    let list = false
    for (const line of text.split("\n")) {
      const head = /^\s*\[+([^\]]+)\]+\s*$/.exec(line)?.[1]
      if (head) {
        section = head
        list = false
      } else if (/^\s*(dependencies|dev|[\w-]+)\s*=\s*\[/.test(line) || list) {
        const ours: boolean =
          list ||
          /^\s*dependencies/.test(line) ||
          /dependencies|groups/.test(section)
        if (ours) {
          for (const m of line.matchAll(/["']([^"']+)["']/g))
            out.push(requirement(m[1]))
        }
        list = ours && !/\]\s*,?\s*(#.*)?$/.test(line)
      } else if (
        /(^|\.)((dev-)?dependencies|packages|dev-packages)$/.test(section)
      ) {
        out.push(/^\s*["']?([\w.-]+)["']?\s*=/.exec(line)?.[1])
      }
    }
    return all(out.filter((x) => x !== "python"))
  }
  if (file === "setup.py" || file === "setup.cfg" || file === "manage.py")
    return []
  return null
}

const PYTHON: Ecosystem = {
  name: "Python",
  code: /\.py$/,
  packages: pythonPackages,
  frameworks: [
    [/^django$/, "Django", "Backend"],
    [/^fastapi$/, "FastAPI", "Backend"],
    [/^flask$/, "Flask", "Backend"],
    [
      /^(litestar|starlette|sanic|aiohttp|tornado|bottle|pyramid)$/,
      "$&",
      "Backend",
    ],
    [/^streamlit$/, "Streamlit", "Frontend"],
  ],
  drivers: [
    [/^(psycopg(2(-binary)?)?|asyncpg|pg8000)$/, "postgres"],
    [
      /^(mysqlclient|pymysql|aiomysql|asyncmy|mysql-connector-python)$/,
      "mysql",
    ],
    [/^aiosqlite$/, "sqlite"],
    [/^(pymssql|mssql-django|pyodbc)$/, "mssql"],
  ],
  clients: [
    [
      /^(psycopg2?|asyncpg|pg8000)(\.\w+)*\.(connect|create_pool|Connection|AsyncConnection|ConnectionPool|AsyncConnectionPool)$/,
      "postgres",
    ],
    [
      /^(MySQLdb|pymysql|aiomysql|mysql\.connector)\.(connect|create_pool)$/,
      "mysql",
    ],
    [/^(sqlite3|aiosqlite)\.connect$/, "sqlite"],
    [/^pymssql\.connect$/, "mssql"],
    [
      /^(pymongo|motor\.motor_asyncio)\.(Async)?(Mongo|IOMotor)Client$/,
      "mongodb",
    ],
    [
      /^redis(\.asyncio)?\.(Redis|StrictRedis|from_url|ConnectionPool)$/,
      "redis",
    ],
    [/^supabase\.(create_client|Client|acreate_client)$/, "supabase"],
  ],
  services: [
    [/^openai$/, "openai"],
    [/^anthropic$/, "@anthropic-ai/sdk"],
    [/^stripe$/, "stripe"],
    [/^twilio$/, "twilio"],
    [/^resend$/, "resend"],
    [/^sentry_sdk$/, "@sentry/node"],
    [/^slack_(sdk|bolt)$/, "@slack/bolt"],
    [/^sendgrid$/, "@sendgrid/mail"],
  ],
  stores: [
    [/^peewee$/, "Peewee"],
    [/^pony$/, "Pony"],
    [/^tortoise$/, "Tortoise"],
    [/^(mongoengine|beanie|odmantic)$/, "$&"],
  ],
}

export const ECOSYSTEMS: Ecosystem[] = [PYTHON]

export const ecosystemOf = (path: string) =>
  ECOSYSTEMS.find((e) => e.code.test(path))

/** Files that list packages; they are read, never run. */
export const isPackageList = (path: string) =>
  ECOSYSTEMS.some((e) => e.packages(path, "") !== null)
