// ---------------------------------------------------------------------------
// Discrete-event jumping clock
// ---------------------------------------------------------------------------

const DEFAULT_MAX_CLOCK_TASKS = 50000;

/** Same-millisecond execution bands; strictly ordered EXPIRE -> TICK -> LAND -> ACT. */
export const ClockBand = {
  EXPIRE: 0,
  TICK: 10,
  LAND: 20,
  ACT: 30,
} as const;
export type ClockBand = (typeof ClockBand)[keyof typeof ClockBand];

type ClockTask = () => void;

interface HeapNode {
  timeMs: number;
  band: ClockBand;
  seq: number;
  run: ClockTask;
}

function comesBefore(a: HeapNode, b: HeapNode): boolean {
  if (a.timeMs !== b.timeMs) return a.timeMs < b.timeMs;
  if (a.band !== b.band) return a.band < b.band;
  return a.seq < b.seq;
}

/** Binary min-heap keyed by (timeMs, band, seq) for O(E log E) discrete-event scheduling. */
class EventMinHeap {
  private readonly items: HeapNode[] = [];

  get size(): number {
    return this.items.length;
  }

  peek(): HeapNode | undefined {
    return this.items[0];
  }

  enqueue(node: HeapNode): void {
    const arr = this.items;
    arr.push(node);
    let idx = arr.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (!comesBefore(arr[idx], arr[parent])) break;
      const tmp = arr[idx];
      arr[idx] = arr[parent];
      arr[parent] = tmp;
      idx = parent;
    }
  }

  pop(): HeapNode | undefined {
    const arr = this.items;
    if (!arr.length) return undefined;
    const head = arr[0];
    const tail = arr.pop()!;
    if (arr.length > 0) {
      arr[0] = tail;
      let idx = 0;
      const len = arr.length;
      for (;;) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && comesBefore(arr[left], arr[smallest])) smallest = left;
        if (right < len && comesBefore(arr[right], arr[smallest])) smallest = right;
        if (smallest === idx) break;
        const tmp = arr[idx];
        arr[idx] = arr[smallest];
        arr[smallest] = tmp;
        idx = smallest;
      }
    }
    return head;
  }
}

export interface JumpingClock {
  readonly now: number;
  readonly latecomers: number;
  readonly size: number;
  readonly processed: number;
  schedule(timeMs: number, band: ClockBand, run: ClockTask): boolean;
  peek(): number | null;
  drain(): void;
}

/** Discrete-event jumping clock that leaps directly between scheduled timestamps. */
export function createJumpingClock(startMs = 0, maxTasks = DEFAULT_MAX_CLOCK_TASKS): JumpingClock {
  const heap = new EventMinHeap();
  let now = Math.max(0, Math.round(startMs));
  let seq = 0;
  let latecomers = 0;
  let processed = 0;

  return {
    get now() {
      return now;
    },
    get latecomers() {
      return latecomers;
    },
    get size() {
      return heap.size;
    },
    get processed() {
      return processed;
    },
    schedule(timeMs, band, run) {
      if (processed + heap.size >= maxTasks) return false;
      let at = Math.round(timeMs);
      if (at < now) {
        latecomers++;
        at = now;
      }
      heap.enqueue({ timeMs: at, band, seq: seq++, run });
      return true;
    },
    peek() {
      return heap.peek()?.timeMs ?? null;
    },
    drain() {
      while (processed < maxTasks) {
        const top = heap.pop();
        if (!top) break;
        if (top.timeMs > now) now = top.timeMs;
        processed++;
        top.run();
      }
    },
  };
}
