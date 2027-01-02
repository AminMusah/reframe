"use client"

import dynamic from "next/dynamic"

// Excalidraw touches window at import time; load it client-side only.
export const LiveMap = dynamic(() => import("./live-map"), {
  ssr: false,
  loading: () => (
    <div className="flex h-dvh items-center justify-center text-sm text-muted-foreground">
      Loading map…
    </div>
  ),
})
