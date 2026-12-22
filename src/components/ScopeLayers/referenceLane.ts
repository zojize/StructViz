interface Box { x: number, y: number, w: number, h: number }

/** Route a downward reference between cards when a direct line crosses one. */
export function referenceLane(from: Box, to: Box, boxes: readonly Box[]): number | undefined {
  const top = from.y + from.h
  if (to.y - top < 28)
    return
  const sx = from.x + from.w / 2
  const sy = from.y + from.h / 2
  const tx = to.x + to.w / 2
  const ty = to.y + to.h / 2
  const lineX = (y: number) => sx + (tx - sx) * (y - sy) / (ty - sy)
  const obstacles = boxes.filter(box => box.y >= top && box.y + box.h <= to.y)
  const blocked = obstacles.some((box) => {
    const x1 = lineX(box.y)
    const x2 = lineX(box.y + box.h)
    return Math.min(x1, x2) < box.x + box.w + 4 && Math.max(x1, x2) > box.x - 4
  })
  if (!blocked)
    return

  // Merge horizontally overlapping intervals. Gaps remain usable even when
  // intermediate rows have different widths or a card has been dragged.
  obstacles.sort((a, b) => a.x - b.x)
  const candidates: number[] = []
  let right = -Infinity
  for (const box of obstacles) {
    if (box.x - 7 > right) {
      if (Number.isFinite(right))
        candidates.push(right)
      candidates.push(box.x - 7)
    }
    right = Math.max(right, box.x + box.w + 7)
  }
  candidates.push(right)
  const cost = (x: number) => Math.abs(x - sx) + Math.abs(x - tx) + Math.abs(x - sx) / 2
  return candidates.reduce((best, x) => cost(x) < cost(best) ? x : best)
}
