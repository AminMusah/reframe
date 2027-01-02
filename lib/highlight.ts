/**
 * Pointing at the elements a question is about. Selecting is how we point, but
 * a selection also opens the shape-properties island, so the island is hidden
 * while we point. Selecting takes a moment; whoever pointed last decides
 * whether the island comes back, or it flashes between two questions.
 */
export type Canvas = {
  select: (ids: string[]) => Promise<void>
  hideIsland: (hidden: boolean) => void
}

let turn = 0

/** Point at these elements; an empty list stops pointing. */
export async function pointAt(canvas: Canvas, ids: string[]): Promise<void> {
  const mine = ++turn
  if (ids.length > 0) canvas.hideIsland(true)
  await canvas.select(ids)
  if (ids.length === 0 && turn === mine) canvas.hideIsland(false)
}
