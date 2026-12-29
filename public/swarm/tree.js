// Number pairs breadth-first. Each pair connects to its sibling, both
// upstream peers and up to two downstream pairs. Appending a viewer
// doesn't invalidate any existing edges.
export function routes(ids, source, self) {
  const viewers = ids.filter(id => id !== source)
  const pair = n => viewers.slice(n * 2, n * 2 + 2)
  if (self === source) return { neighbors: pair(0), parents: [] }
  const n = Math.floor(viewers.indexOf(self) / 2)
  if (n < 0) return { neighbors: [], parents: [] }
  const parents = n ? pair(Math.floor((n - 1) / 2)) : [source]
  const siblings = pair(n)
  return {
    parents, siblings, n,
    neighbors: [...parents, ...siblings.filter(id => id !== self),
      ...pair(2 * n + 1), ...pair(2 * n + 2)]
  }
}

// A single first-hop peer fetches each block. With two healthy paths,
// alternate which parent serves the left and right child pairs.
export function upstream(route, index, self) {
  const { parents, siblings, n } = route
  if (!n) {
    const seed = siblings[index % siblings.length]
    return self === seed ? parents : [seed, ...parents]
  }
  return (index + n) % 2 ? [parents[1], parents[0]] : parents
}
