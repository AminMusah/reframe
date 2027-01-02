"use client"

import * as React from "react"

import type { Change, Snapshot } from "@/packages/codemap/src/protocol"

/** Where the local program listens. Kept in this browser only. */
export type Link = { port: number; token: string; name?: string }

const KEY = "reframe:live-map"

export function savedLink(): Link | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Link | null
    return v && Number.isInteger(v.port) && typeof v.token === "string"
      ? v
      : null
  } catch {
    return null
  }
}

/** Read `#port=…&token=…` once, remember it, and clean the address bar. */
function takeLink(): Link | null {
  const h = new URLSearchParams(window.location.hash.slice(1))
  const port = Number(h.get("port"))
  const token = h.get("token")
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !token) {
    return savedLink()
  }
  const link = { port, token }
  localStorage.setItem(KEY, JSON.stringify(link))
  window.history.replaceState(null, "", window.location.pathname)
  return link
}

export type Status = "none" | "connecting" | "live" | "lost" | "refused"

export function useLiveMap() {
  const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null)
  const [status, setStatus] = React.useState<Status>("connecting")
  const link = React.useRef<Link | null>(null)

  React.useEffect(() => {
    const stop = new AbortController()
    void (async () => {
      const l = (link.current = takeLink())
      if (!l) return setStatus("none")
      while (!stop.signal.aborted) {
        try {
          const res = await fetch(`http://127.0.0.1:${l.port}/map`, {
            headers: { Authorization: `Bearer ${l.token}` },
            signal: stop.signal,
          })
          // A new run of the program has a new token; its own link opens it.
          if (res.status === 401) return setStatus("refused")
          if (!res.ok || !res.body) throw new Error(String(res.status))
          for await (const s of lines(res.body)) {
            setSnapshot(s)
            setStatus("live")
            localStorage.setItem(
              KEY,
              JSON.stringify({ ...l, name: s.project.name })
            )
          }
        } catch {
          // Not running, or stopped: keep trying quietly.
        }
        if (stop.signal.aborted) return
        setStatus("lost")
        await new Promise((r) => setTimeout(r, 1500))
      }
    })()
    return () => stop.abort()
  }, [])

  const change = React.useCallback(async (c: Change) => {
    const l = link.current
    if (!l) return false
    try {
      const res = await fetch(`http://127.0.0.1:${l.port}/change`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${l.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(c),
      })
      return res.ok
    } catch {
      return false
    }
  }, [])

  return { snapshot, status, change }
}

async function* lines(body: ReadableStream<Uint8Array>) {
  const reader = body.pipeThrough(new TextDecoderStream() as never).getReader()
  let rest = ""
  for (;;) {
    const { done, value } = (await reader.read()) as unknown as {
      done: boolean
      value: string
    }
    if (done) return
    rest += value
    for (let i; (i = rest.indexOf("\n")) >= 0; rest = rest.slice(i + 1)) {
      const line = rest.slice(0, i)
      if (line) yield JSON.parse(line) as Snapshot
    }
  }
}
