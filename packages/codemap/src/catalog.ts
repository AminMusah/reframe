/**
 * What well-known packages and hosts stand for. A catalogue entry never puts
 * anything on the map by itself: the code has to use it.
 */
export type ServiceInfo = { id: string; name: string; category: string }

const s = (id: string, name: string, category: string): ServiceInfo => ({
  id,
  name,
  category,
})

const AI: Record<string, ServiceInfo> = {
  anthropic: s("anthropic", "Anthropic", "ai"),
  openai: s("openai", "OpenAI", "ai"),
  google: s("google-ai", "Google AI", "ai"),
  "google-vertex": s("google-vertex", "Google Vertex AI", "ai"),
  groq: s("groq", "Groq", "ai"),
  mistral: s("mistral", "Mistral", "ai"),
  cohere: s("cohere", "Cohere", "ai"),
  xai: s("xai", "xAI", "ai"),
  azure: s("azure-openai", "Azure OpenAI", "ai"),
  "amazon-bedrock": s("bedrock", "Amazon Bedrock", "ai"),
  deepseek: s("deepseek", "DeepSeek", "ai"),
  fireworks: s("fireworks", "Fireworks", "ai"),
  togetherai: s("together", "Together AI", "ai"),
  perplexity: s("perplexity", "Perplexity", "ai"),
  cerebras: s("cerebras", "Cerebras", "ai"),
  replicate: s("replicate", "Replicate", "ai"),
  fal: s("fal", "fal", "ai"),
  elevenlabs: s("elevenlabs", "ElevenLabs", "ai"),
  deepgram: s("deepgram", "Deepgram", "ai"),
  gateway: s("vercel-ai-gateway", "Vercel AI Gateway", "ai"),
}

const PACKAGES: Record<string, ServiceInfo> = {
  "@anthropic-ai/sdk": AI.anthropic,
  openai: AI.openai,
  "@google/genai": AI.google,
  "@google/generative-ai": AI.google,
  "groq-sdk": AI.groq,
  "@mistralai/mistralai": AI.mistral,
  "cohere-ai": AI.cohere,
  replicate: AI.replicate,
  "@openrouter/ai-sdk-provider": s("openrouter", "OpenRouter", "ai"),
  "@openrouter/sdk": s("openrouter", "OpenRouter", "ai"),
  stripe: s("stripe", "Stripe", "payments"),
  "@stripe/stripe-js": s("stripe", "Stripe", "payments"),
  "@stripe/react-stripe-js": s("stripe", "Stripe", "payments"),
  "@paddle/paddle-node-sdk": s("paddle", "Paddle", "payments"),
  "@polar-sh/sdk": s("polar", "Polar", "payments"),
  resend: s("resend", "Resend", "email"),
  postmark: s("postmark", "Postmark", "email"),
  "@sendgrid/mail": s("sendgrid", "SendGrid", "email"),
  "mailgun.js": s("mailgun", "Mailgun", "email"),
  twilio: s("twilio", "Twilio", "messaging"),
  "@slack/web-api": s("slack", "Slack", "messaging"),
  "@slack/bolt": s("slack", "Slack", "messaging"),
  "discord.js": s("discord", "Discord", "messaging"),
  pusher: s("pusher", "Pusher", "messaging"),
  "pusher-js": s("pusher", "Pusher", "messaging"),
  ably: s("ably", "Ably", "messaging"),
  "@vercel/analytics": s("vercel-analytics", "Vercel Analytics", "analytics"),
  "@vercel/speed-insights": s(
    "vercel-speed-insights",
    "Vercel Speed Insights",
    "analytics"
  ),
  "posthog-js": s("posthog", "PostHog", "analytics"),
  "posthog-node": s("posthog", "PostHog", "analytics"),
  "mixpanel-browser": s("mixpanel", "Mixpanel", "analytics"),
  mixpanel: s("mixpanel", "Mixpanel", "analytics"),
  "@vercel/blob": s("vercel-blob", "Vercel Blob", "files"),
  cloudinary: s("cloudinary", "Cloudinary", "files"),
  uploadthing: s("uploadthing", "UploadThing", "files"),
  algoliasearch: s("algolia", "Algolia", "search"),
  "@octokit/rest": s("github-api", "GitHub API", "developer"),
  octokit: s("github-api", "GitHub API", "developer"),
  inngest: s("inngest", "Inngest", "jobs"),
  "@trigger.dev/sdk": s("trigger", "Trigger.dev", "jobs"),
  "firebase-admin": s("firebase", "Firebase", "backend"),
  firebase: s("firebase", "Firebase", "backend"),
  "@notionhq/client": s("notion", "Notion", "developer"),
  "@linear/sdk": s("linear", "Linear", "developer"),
  plaid: s("plaid", "Plaid", "payments"),
  "livekit-server-sdk": s("livekit", "LiveKit", "messaging"),
  "livekit-client": s("livekit", "LiveKit", "messaging"),
  "@livekit/components-react": s("livekit", "LiveKit", "messaging"),
}

/** Not providers, though they share the scope. */
const AI_SDK_PLUMBING = new Set([
  "provider",
  "provider-utils",
  "react",
  "vue",
  "svelte",
  "angular",
  "rsc",
  "mcp",
  "ui-utils",
  "openai-compatible",
  "devtools",
  "otel",
  "langchain",
  "llamaindex",
])

const words = (slug: string) =>
  slug
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ")

/** "@scope/pkg/sub" → "@scope/pkg" */
export function packageOf(spec: string): string {
  const parts = spec.split("/")
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]
}

export function serviceForPackage(spec: string): ServiceInfo | null {
  const pkg = packageOf(spec)
  if (Object.hasOwn(PACKAGES, pkg)) return PACKAGES[pkg]
  const sdk = /^@ai-sdk\/(.+)$/.exec(pkg)?.[1]
  if (sdk && !AI_SDK_PLUMBING.has(sdk)) {
    return Object.hasOwn(AI, sdk) ? AI[sdk] : s(sdk, words(sdk), "ai")
  }
  const aws = /^@aws-sdk\/client-(.+)$/.exec(pkg)?.[1]
  if (aws) {
    const name = aws.length <= 4 ? aws.toUpperCase() : words(aws)
    return s(`aws-${aws}`, `AWS ${name}`, "aws")
  }
  const gcp = /^@google-cloud\/(.+)$/.exec(pkg)?.[1]
  if (gcp) return s(`gcp-${gcp}`, `Google Cloud ${words(gcp)}`, "gcp")
  if (pkg.startsWith("@sentry/")) return s("sentry", "Sentry", "monitoring")
  if (pkg.startsWith("@clerk/")) return s("clerk", "Clerk", "sign-in")
  if (pkg.startsWith("@auth0/")) return s("auth0", "Auth0", "sign-in")
  if (pkg.startsWith("@datadog/")) return s("datadog", "Datadog", "monitoring")
  return null
}

/** They define tables in ways nothing here reads yet. */
const STORES: [RegExp, string][] = [
  [/^django\.db(\.|$)/, "Django"],
  [/^(jakarta|javax)\.persistence$/, "JPA"],
  [/^org\.springframework\.data\.mongodb(\.|$)/, "Spring Data MongoDB"],
  [/^Doctrine\\ORM(\\|$)|^doctrine\/orm$/, "Doctrine"],
  [/^(Npgsql\.|Microsoft\.)?EntityFrameworkCore(\.|$)/, "Entity Framework"],
  [/^(gorm\.io\/gorm|github\.com\/jinzhu\/gorm)$/, "GORM"],
  [/^(xorm\.io|github\.com\/go-xorm)\/xorm$/, "XORM"],
  [/^(rails|activerecord)$/, "Active Record"],
  [/^Illuminate\\Database(\\|$)/, "Eloquent"],
  [/^(flask_)?sqlalchemy(\.|$)|^sqlmodel$/, "SQLAlchemy"],
  [/^(@nestjs\/)?mongoose$/, "Mongoose"],
  [/^drizzle-orm\/[a-z]+-core$/, "Drizzle"],
  [/^convex\/server$/, "Convex"],
  [/^(@nestjs\/)?typeorm$/, "TypeORM"],
  [/^(@nestjs\/)?sequelize(-typescript)?$/, "Sequelize"],
  [/^@mikro-orm\//, "MikroORM"],
  [/^(objection|knex|bookshelf|kysely|waterline)$/, "$&"],
  [/^@typegoose\/typegoose$/, "Typegoose"],
  [/^@aws-sdk\/lib-dynamodb$/, "DynamoDB"],
]
export function storeOf(spec: string): string | null {
  const pkg = packageOf(spec)
  const hit = STORES.find(([re]) => re.test(pkg) || re.test(spec))
  return hit ? hit[1].replace("$&", pkg) : null
}

/** Seen everywhere and connecting to nothing. Not naming one only adds a word. */
const HELPERS =
  /^(react|react-dom|next|express|fastify|hono|koa|zod|rxjs|lodash|clsx|typescript|tslib|dotenv|reflect-metadata|tailwind-merge|class-variance-authority|lucide-react|date-fns|dayjs|moment|uuid|nanoid|ai|eve|convex|drizzle-orm|@prisma\/client|server-only|client-only)$|^@(types|radix-ui|base-ui|nestjs|hookform|tanstack|tiptap|dnd-kit|fontsource|hugeicons|heroicons|tabler)\//
export const isHelper = (spec: string) =>
  HELPERS.test(packageOf(spec)) ||
  AI_SDK_PLUMBING.has(spec.replace("@ai-sdk/", ""))

const HOSTS: [RegExp, ServiceInfo][] = [
  [/(^|\.)anthropic\.com$/, AI.anthropic],
  [/(^|\.)openai\.com$/, AI.openai],
  [/(^|\.)openrouter\.ai$/, PACKAGES["@openrouter/sdk"]],
  [/^generativelanguage\.googleapis\.com$/, AI.google],
  [/(^|\.)groq\.com$/, AI.groq],
  [/(^|\.)stripe\.com$/, PACKAGES.stripe],
  [/(^|\.)resend\.com$/, PACKAGES.resend],
  [/(^|\.)slack\.com$/, PACKAGES["@slack/bolt"]],
  [/^api\.github\.com$/, PACKAGES.octokit],
  [/(^|\.)(twitter|x)\.com$/, s("x", "X", "social")],
  [/(^|\.)(facebook|instagram)\.com$/, s("meta", "Meta", "social")],
  [/(^|\.)reddit\.com$/, s("reddit", "Reddit", "social")],
  [/(^|\.)tavily\.com$/, s("tavily", "Tavily", "search")],
  [/(^|\.)exa\.ai$/, s("exa", "Exa", "search")],
  [/^api\.search\.brave\.com$/, s("brave-search", "Brave Search", "search")],
  [/^serpapi\.com$/, s("serpapi", "SerpApi", "search")],
  [/(^|\.)firecrawl\.dev$/, s("firecrawl", "Firecrawl", "search")],
]

export const serviceForHost = (host: string) =>
  HOSTS.find(([re]) => re.test(host))?.[1] ?? null

/** Names nobody can own, used in docs and tests; and this machine. */
export const isPlaceholderHost = (host: string) =>
  !host.includes(".") ||
  /(^|\.)(example|test|invalid|localhost|local|internal)$/.test(host) ||
  /(^|\.)example\.(com|org|net)$/.test(host) ||
  /^[\d.]+$/.test(host) ||
  /(^|\.)(w3\.org|schema\.org|json-schema\.org|json\.schemastore\.org)$/.test(
    host
  )

const SIGN_IN: Record<string, string> = {
  GITHUB: "GitHub",
  GOOGLE: "Google",
  DISCORD: "Discord",
  TWITTER: "X",
  X: "X",
  FACEBOOK: "Facebook",
  APPLE: "Apple",
  MICROSOFT: "Microsoft",
  GITLAB: "GitLab",
  LINKEDIN: "LinkedIn",
  SLACK: "Slack",
  SPOTIFY: "Spotify",
  TWITCH: "Twitch",
  NOTION: "Notion",
}

/** An OAuth client id or secret read from the environment names its provider. */
export function signInForEnv(name: string): ServiceInfo | null {
  const who = /^(?:AUTH_)?([A-Z]+)_(?:OAUTH_)?CLIENT_(?:ID|SECRET)$/.exec(
    name
  )?.[1]
  if (!who || !Object.hasOwn(SIGN_IN, who)) return null
  const label = SIGN_IN[who]
  return s(`sign-in-${label.toLowerCase()}`, `${label} sign-in`, "sign-in")
}

export type DatabaseInfo = {
  id: string
  name: string
  /** Shares tables defined in SQL files. */
  sql: boolean
  tableWord: "table" | "collection" | "key"
}

const db = (
  id: string,
  name: string,
  sql: boolean,
  tableWord: DatabaseInfo["tableWord"] = "table"
): DatabaseInfo => ({ id, name, sql, tableWord })

export const DATABASES = {
  postgres: db("postgres", "PostgreSQL", true),
  mysql: db("mysql", "MySQL", true),
  sqlite: db("sqlite", "SQLite", true),
  mssql: db("mssql", "SQL Server", true),
  mongodb: db("mongodb", "MongoDB", false, "collection"),
  redis: db("redis", "Redis", false, "key"),
  supabase: db("supabase", "Supabase", true),
  convex: db("convex", "Convex database", false),
  /** Tables are declared, and nothing says for which engine. */
  sql: db("sql", "SQL database", true),
} as const

/** The export that opens a connection. Error classes and types do not count. */
const CLIENTS: Record<string, [keyof typeof DATABASES, RegExp]> = {
  pg: ["postgres", /^(default|\*|Pool|Client|native)$/],
  postgres: ["postgres", /^(default|\*)$/],
  "@neondatabase/serverless": ["postgres", /^(neon|Pool|Client)$/],
  "@vercel/postgres": ["postgres", /^(sql|db|createPool|createClient)$/],
  "@electric-sql/pglite": ["postgres", /^PGlite$/],
  mysql2: ["mysql", /^(default|\*|createPool|createConnection)$/],
  mysql: ["mysql", /^(default|\*|createPool|createConnection)$/],
  "@planetscale/database": ["mysql", /^(connect|Client)$/],
  "better-sqlite3": ["sqlite", /^(default|\*)$/],
  "@libsql/client": ["sqlite", /^createClient$/],
  "node:sqlite": ["sqlite", /^DatabaseSync$/],
  mssql: ["mssql", /^(default|\*|connect|ConnectionPool)$/],
  mongodb: ["mongodb", /^MongoClient$/],
  mongoose: ["mongodb", /^(default|\*|connect|createConnection|model)$/],
  redis: ["redis", /^(createClient|createCluster)$/],
  ioredis: ["redis", /^(default|\*|Redis|Cluster)$/],
  "@upstash/redis": ["redis", /^Redis$/],
  "@supabase/supabase-js": ["supabase", /^createClient$/],
  "@supabase/ssr": ["supabase", /^create(Browser|Server)Client$/],
}

/** Drivers that an ORM loads by itself, so no code imports them. */
const DRIVERS: Record<string, keyof typeof DATABASES> = {
  sqlite3: "sqlite",
  "sql.js": "sqlite",
  mariadb: "mysql",
  tedious: "mssql",
  "pg-native": "postgres",
}
export function driverFor(pkg: string): keyof typeof DATABASES | null {
  if (Object.hasOwn(DRIVERS, pkg)) return DRIVERS[pkg]
  return Object.hasOwn(CLIENTS, pkg) ? CLIENTS[pkg][0] : null
}

export const hasClient = (spec: string) =>
  Object.hasOwn(CLIENTS, packageOf(spec))

/** `drizzle(url)` from `drizzle-orm/<driver>` opens the connection itself. */
const DRIZZLE: [RegExp, keyof typeof DATABASES][] = [
  [
    /^(node-postgres|postgres-js|neon-\w+|vercel-postgres|pglite|aws-data-api\/pg|xata-http|bun-sql)$/,
    "postgres",
  ],
  [/^(mysql2|planetscale-serverless|tidb-serverless|mysql-proxy)$/, "mysql"],
  [
    /^(better-sqlite3|libsql|bun-sqlite|d1|expo-sqlite|op-sqlite|sql-js|durable-sqlite)(\/|$)/,
    "sqlite",
  ],
  [/^node-mssql$/, "mssql"],
]

export function databaseForImport(
  spec: string,
  name: string
): DatabaseInfo | null {
  const pkg = packageOf(spec)
  if (pkg === "drizzle-orm" && name === "drizzle") {
    const driver = spec.slice("drizzle-orm/".length)
    const hit = DRIZZLE.find(([re]) => re.test(driver))
    return hit ? DATABASES[hit[1]] : null
  }
  if (!Object.hasOwn(CLIENTS, pkg)) return null
  const [id, names] = CLIENTS[pkg]
  return names.test(name) ? DATABASES[id] : null
}

/** Frameworks that make a package something that runs, most telling first. */
export const FRAMEWORKS: [RegExp, string, string][] = [
  [/^next$/, "Next.js", "Frontend"],
  [/^nuxt$/, "Nuxt", "Frontend"],
  [/^astro$/, "Astro", "Frontend"],
  [/^@sveltejs\/kit$/, "SvelteKit", "Frontend"],
  [/^@remix-run\/react$/, "Remix", "Frontend"],
  [/^@tanstack\/react-start$/, "TanStack Start", "Frontend"],
  [/^expo$/, "Expo", "Mobile app"],
  [/^electron$/, "Electron", "Desktop app"],
  [/^@nestjs\/core$/, "NestJS", "Backend"],
  [/^express$/, "Express", "Backend"],
  [/^fastify$/, "Fastify", "Backend"],
  [/^hono$/, "Hono", "Backend"],
  [/^koa$/, "Koa", "Backend"],
]
export const titleOf = words
