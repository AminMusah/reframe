import { LiveMap } from "@/components/map"

export const metadata = { title: "Live map · Reframe" }

/**
 * Outside the (app) group on purpose: the map needs no account and no Convex,
 * and nothing about the project leaves this machine. It talks to the local
 * program behind `pnpm map`, so for now it exists in development only.
 */
export default function MapPage() {
  if (process.env.NODE_ENV !== "development") {
    return (
      <main className="flex h-dvh items-center justify-center px-6 text-sm text-muted-foreground">
        The live map runs on your own machine for now.
      </main>
    )
  }
  return <LiveMap />
}
