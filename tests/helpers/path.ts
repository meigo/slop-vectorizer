/** One absolute subpath (unoptimized output, without its leading M) as cubics; an L becomes the
 *  cubic whose handles sit on its ends. */
export function parseSubpath(sub: string): number[][] {
  const out: number[][] = []
  let x = 0,
    y = 0
  for (const [, cmd, args] of ('M' + sub).matchAll(/([MLC])([^MLCZ]*)/g)) {
    const n = args.trim().split(/\s+/).map(Number)
    if (cmd === 'L') out.push([x, y, x, y, ...n, ...n])
    if (cmd === 'C') out.push([x, y, ...n])
    ;[x, y] = n.slice(-2)
  }
  return out
}
