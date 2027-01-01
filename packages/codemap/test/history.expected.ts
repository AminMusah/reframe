/**
 * What the map must say at known commits of this repository. Written from the
 * commits themselves before the scanner existed; never edit it to match the
 * scanner's output.
 */
export type Expected = {
  commit: string
  why: string
  apps: string[]
  databases: string[]
  tables: string[]
  services: string[]
  /** "from -> to", by name, between top-level boxes. */
  edges: string[]
}

export const HISTORY: Expected[] = [
  {
    commit: "a27def6",
    why: "UI packages, recharts among them: no service, no database",
    apps: ["Frontend"],
    databases: [],
    tables: [],
    services: [],
    edges: [],
  },
  {
    commit: "89b7033",
    why: "Convex arrives with one table",
    apps: ["Backend", "Frontend"],
    databases: ["Convex database"],
    tables: ["projects"],
    services: [],
    edges: ["Backend -> Convex database", "Frontend -> Backend"],
  },
  {
    commit: "86c2783",
    why: "Google, Groq and OpenRouter join Anthropic and OpenAI",
    apps: ["Backend", "Frontend"],
    databases: ["Convex database"],
    tables: ["briefs", "interviews", "projects"],
    services: [
      "Anthropic",
      "GitHub sign-in",
      "Google AI",
      "Google sign-in",
      "Groq",
      "OpenAI",
      "OpenRouter",
    ],
    edges: [
      "Backend -> Anthropic",
      "Backend -> Convex database",
      "Backend -> GitHub sign-in",
      "Backend -> Google AI",
      "Backend -> Google sign-in",
      "Backend -> Groq",
      "Backend -> OpenAI",
      "Backend -> OpenRouter",
      "Frontend -> Backend",
    ],
  },
  {
    commit: "367c4ae",
    why: "Groq dropped, nothing else",
    apps: ["Backend", "Frontend"],
    databases: ["Convex database"],
    tables: ["briefs", "interviews", "projects"],
    services: [
      "Anthropic",
      "GitHub sign-in",
      "Google AI",
      "Google sign-in",
      "OpenAI",
      "OpenRouter",
    ],
    edges: [
      "Backend -> Anthropic",
      "Backend -> Convex database",
      "Backend -> GitHub sign-in",
      "Backend -> Google AI",
      "Backend -> Google sign-in",
      "Backend -> OpenAI",
      "Backend -> OpenRouter",
      "Frontend -> Backend",
    ],
  },
  {
    commit: "f1ba6f7",
    why: "master when the scanner was written",
    apps: ["Backend", "Frontend"],
    databases: ["Convex database"],
    tables: ["briefs", "interviews", "pendingLinks", "projects"],
    services: [
      "Anthropic",
      "GitHub sign-in",
      "Google AI",
      "Google sign-in",
      "OpenAI",
      "OpenRouter",
      "Vercel Analytics",
    ],
    edges: [
      "Backend -> Anthropic",
      "Backend -> Convex database",
      "Backend -> GitHub sign-in",
      "Backend -> Google AI",
      "Backend -> Google sign-in",
      "Backend -> OpenAI",
      "Backend -> OpenRouter",
      "Frontend -> Backend",
      "Frontend -> Vercel Analytics",
    ],
  },
]
