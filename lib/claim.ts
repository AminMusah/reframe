/**
 * Take over what was made before signing in. The connection to the server
 * becomes the new user's a moment after the session does; until then the
 * server answers "anonymous", and we ask again.
 */
export async function claimDrawings(
  complete: () => Promise<unknown>,
  {
    attempts = 15,
    wait = () => new Promise<void>((r) => setTimeout(r, 1000)),
    cancelled = () => false,
  }: {
    attempts?: number
    wait?: () => Promise<void>
    cancelled?: () => boolean
  } = {}
): Promise<void> {
  for (let attempt = 0; attempt < attempts && !cancelled(); attempt++) {
    try {
      await complete()
      return
    } catch (err) {
      const code = (err as { data?: { code?: string } }).data?.code
      if (code !== "anonymous") {
        console.warn("could not claim earlier drawings", err)
        return
      }
      await wait()
    }
  }
}
