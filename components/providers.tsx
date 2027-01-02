"use client"

import {
  ConvexBetterAuthProvider,
  type AuthClient,
} from "@convex-dev/better-auth/react"
import { ConvexReactClient, useConvexAuth, useMutation } from "convex/react"
import * as React from "react"

import { api } from "@/convex/_generated/api"
import { authClient } from "@/lib/auth-client"
import { claimDrawings } from "@/lib/claim"
import { armLeaveGuard } from "@/lib/leave"
import { PENDING_LINK_KEY } from "@/lib/pending-link"

const convex = new ConvexReactClient(process.env.NEXT_PUBLIC_CONVEX_URL!, {
  expectAuth: true,
})

export function Providers({ children }: { children: React.ReactNode }) {
  React.useEffect(() => armLeaveGuard(), [])
  return (
    // The provider types its client generically; a client with concrete
    // plugins (anonymous) infers a narrower session type that TS rejects.
    <ConvexBetterAuthProvider
      client={convex}
      authClient={authClient as unknown as AuthClient}
    >
      <AnonymousSignIn>{children}</AnonymousSignIn>
    </ConvexBetterAuthProvider>
  )
}

function pendingToken(): string | null {
  try {
    return localStorage.getItem(PENDING_LINK_KEY)
  } catch {
    return null
  }
}

/**
 * Every visitor gets an anonymous account on first load so every row has an
 * owner. Children render only once Convex has an authenticated identity.
 */
function AnonymousSignIn({ children }: { children: React.ReactNode }) {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const { data: session, isPending } = authClient.useSession()
  const attempted = React.useRef(false)
  const completeLink = useMutation(api.users.completeLink)
  // Back from an OAuth redirect with a prepareLink token: claim the anonymous
  // user's work before anything renders, so the drawing in the URL is ours.
  const [linking, setLinking] = React.useState(() => !!pendingToken())
  // Read once: the provider strips `ott` from the URL as it verifies it.
  const [hadOtt] = React.useState(
    () =>
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).has("ott")
  )
  React.useEffect(() => {
    if (!linking || !isAuthenticated || !session) return
    const user = session.user as { isAnonymous?: boolean | null }
    if (user.isAnonymous && hadOtt) return // the new session is on its way
    const clear = () => {
      try {
        localStorage.removeItem(PENDING_LINK_KEY)
      } catch {}
      setLinking(false)
    }
    if (user.isAnonymous) return clear() // the sign-in never completed
    const token = pendingToken()
    if (!token) return clear()
    let cancelled = false
    void claimDrawings(() => completeLink({ token }), {
      cancelled: () => cancelled,
    }).then(() => {
      if (!cancelled) clear()
    })
    return () => {
      cancelled = true
    }
  }, [linking, hadOtt, isAuthenticated, session, completeLink])

  React.useEffect(() => {
    if (isPending) return
    if (session) {
      // A later sign-out should get a fresh anonymous session again.
      attempted.current = false
      return
    }
    if (attempted.current) return
    attempted.current = true
    void authClient.signIn.anonymous()
  }, [isPending, session])

  if (isLoading || !isAuthenticated || linking) {
    return (
      <div className="flex h-dvh items-center justify-center text-sm text-muted-foreground">
        Loading…
      </div>
    )
  }
  return <>{children}</>
}
