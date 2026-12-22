/** Groups numbers that have been joined, directly or through others. */
export class UnionFind {
  private parent: number[] = [];

  add(): number {
    return this.parent.push(this.parent.length) - 1;
  }

  find(a: number): number {
    let root = a;
    while (this.parent[root] !== root) root = this.parent[root]!;
    while (this.parent[a] !== root) {
      const next = this.parent[a]!;
      this.parent[a] = root;
      a = next;
    }
    return root;
  }

  join(a: number, b: number): void {
    const [ra, rb] = [this.find(a), this.find(b)];
    // The lower number wins, so results don't depend on the order of joining.
    if (ra < rb) this.parent[rb] = ra;
    else this.parent[ra] = rb;
  }

  /** Numbers the groups 0, 1, 2... in order, and returns the group of every member. */
  groups(): { count: number; of: number[] } {
    const ids = new Map<number, number>();
    const of = this.parent.map((_, i) => {
      const root = this.find(i);
      if (!ids.has(root)) ids.set(root, ids.size);
      return ids.get(root)!;
    });
    return { count: ids.size, of };
  }
}
