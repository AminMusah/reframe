"use client"

import { useMutation } from "convex/react"
import { useRouter } from "next/navigation"
import * as React from "react"

import { api } from "@/convex/_generated/api"
import { leaveTo } from "@/lib/leave"
import { createNavigation } from "@/lib/navigation"

/** Every way to another page of the app; see lib/navigation.ts. */
export function useNavigation() {
  const router = useRouter()
  const openMostRecent = useMutation(api.projects.openMostRecent)
  return React.useMemo(
    () =>
      createNavigation({
        push: (url) => router.push(url),
        replace: (url) => router.replace(url),
        openMostRecent: () => openMostRecent(),
        reload: leaveTo,
      }),
    [openMostRecent, router]
  )
}
