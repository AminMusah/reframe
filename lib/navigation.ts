/** Shared by every component that navigates. */
let goingHome: Promise<void> | null = null

/**
 * Every way to another page of the app. Components get it from
 * `useNavigation()`; nothing else touches the router or `window.location`
 * (ESLint says so), because on the static export `/` and `/?p=…` are one page
 * and a plain `replace("/")` leaves it blank.
 */
export function createNavigation(deps: {
  push: (url: string) => void
  replace: (url: string) => void
  /** The most recent drawing, made on the spot when there is none. */
  openMostRecent: () => Promise<string>
  /** Load the page afresh. */
  reload: (url: string) => void
}) {
  const goHome = async () => {
    try {
      deps.replace(`/?p=${await deps.openMostRecent()}`)
    } catch (err) {
      // Between a sign-out or account deletion and the next anonymous
      // session there is a moment with no identity; a fresh load sorts it.
      if (!String(err).includes("Unauthenticated")) throw err
      deps.reload("/")
    }
  }

  return {
    openDrawing: (id: string) => deps.push(`/?p=${id}`),
    openMap: () => deps.push("/map"),
    /**
     * Open the most recent drawing. A deleted drawing asks for this twice, from
     * the menu and from the page that notices it is gone: that is one trip.
     */
    goHome: () =>
      (goingHome ??= goHome().finally(() => {
        goingHome = null
      })),
  }
}
