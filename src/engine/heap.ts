/** Future events, earliest first. */
export class EventHeap<T extends { time: number }> {
  private items: T[] = [];

  peek(): T | undefined {
    return this.items[0];
  }

  push(item: T): void {
    const a = this.items;
    let i = a.push(item) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (a[parent]!.time <= item.time) break;
      a[i] = a[parent]!;
      i = parent;
    }
    a[i] = item;
  }

  pop(): T | undefined {
    const a = this.items;
    const first = a[0];
    const last = a.pop();
    if (a.length === 0 || last === undefined) return first;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= a.length) break;
      if (child + 1 < a.length && a[child + 1]!.time < a[child]!.time) child++;
      if (a[child]!.time >= last.time) break;
      a[i] = a[child]!;
      i = child;
    }
    a[i] = last;
    return first;
  }
}
