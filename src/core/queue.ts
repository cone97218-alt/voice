import { getSettings } from './settings';

/**
 * 并发调度（自己写的，不是抄小手机）。
 *
 * 小手机是"一次只做一句 + 预读下一句"，够用但没有并发概念。这里需要的是：
 * - **按引擎限流**：同一家服务的并发上限不同（有的只允许 1–2 个），超了会 429。
 * - **同 key 合并**：同一句正在生成时，第二个请求等它的结果，不重复付费。
 * - **优先级**：用户点的那一句 > 提前生成 > 后台预读。
 * - **逐个取消**：切句/关面板时只停该停的，不牵连其他。
 *
 * 用法：
 *   const audio = await queue.submit({ key, engine: 'fish', priority: 10, run: (signal) => ... });
 */

export interface TaskOptions<T> {
  /** 缓存 key；相同的 key 会被合并成一个任务 */
  key: string;
  /** 用来算并发额度 */
  engine: string;
  /** 数字越大越先执行 */
  priority?: number;
  run: (signal: AbortSignal) => Promise<T>;
  /** 调用方自己的取消信号 */
  signal?: AbortSignal;
}

interface Waiter<T> {
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
}

interface Entry<T> {
  key: string;
  engine: string;
  priority: number;
  run: (signal: AbortSignal) => Promise<T>;
  controller: AbortController;
  waiters: Set<Waiter<T>>;
}

export interface QueueStats {
  running: number;
  waiting: number;
  byEngine: Record<string, number>;
}

class VoiceQueue {
  private waiting: Entry<any>[] = [];
  private running = new Map<string, number>();
  private inflight = new Map<string, Entry<any>>();
  private listeners = new Set<(stats: QueueStats) => void>();

  limit(): number {
    return getSettings().general.concurrency || 1;
  }

  submit<T>(options: TaskOptions<T>): Promise<T> {
    const { key, engine, run } = options;
    const priority = options.priority ?? 0;

    if (options.signal?.aborted) {
      return Promise.reject(new DOMException('已取消', 'AbortError'));
    }

    // 排队中的和正在跑的都算"在路上"：同一句话连点两次只付一次钱
    let entry = this.inflight.get(key) as Entry<T> | undefined;
    if (!entry) {
      entry = {
        key,
        engine,
        priority,
        run,
        controller: new AbortController(),
        waiters: new Set(),
      };
      this.inflight.set(key, entry);
      // 优先级高的排前面；同优先级保持先来先做
      const at = this.waiting.findIndex((item) => (item.priority ?? 0) < priority);
      if (at < 0) this.waiting.push(entry);
      else this.waiting.splice(at, 0, entry);
    }

    const promise = this.attach(entry, options.signal);
    this.pump();
    return promise;
  }

  /** 所有调用方（含首个）统一挂载：单个调用方取消只影响自己，无人等待时才中止底层任务。 */
  private attach<T>(entry: Entry<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const waiter: Waiter<T> = {
        resolve: (value) => {
          if (done) return;
          done = true;
          waiter.cleanup();
          resolve(value);
        },
        reject: (error) => {
          if (done) return;
          done = true;
          waiter.cleanup();
          reject(error);
        },
        cleanup: () => {
          signal?.removeEventListener('abort', onAbort);
        },
      };
      const onAbort = (): void => {
        entry.waiters.delete(waiter);
        waiter.reject(new DOMException('已取消', 'AbortError'));
        if (entry.waiters.size === 0) {
          if (!this.remove(entry)) {
            entry.controller.abort(new DOMException('已取消', 'AbortError'));
          }
        }
      };
      if (signal) {
        if (signal.aborted) {
          reject(new DOMException('已取消', 'AbortError'));
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      entry.waiters.add(waiter);
    });
  }

  private remove(entry: Entry<any>): boolean {
    const at = this.waiting.indexOf(entry);
    if (at < 0) return false;
    this.waiting.splice(at, 1);
    this.inflight.delete(entry.key);
    this.settle(entry, undefined, new DOMException('已取消', 'AbortError'));
    this.emit();
    return true;
  }

  private settle(entry: Entry<any>, value: unknown, error?: unknown): void {
    const list = [...entry.waiters];
    entry.waiters.clear();
    for (const waiter of list) {
      if (error !== undefined) waiter.reject(error);
      else waiter.resolve(value);
    }
  }

  private pump(): void {
    const limit = this.limit();
    let started = false;
    while (this.waiting.length) {
      const idx = this.waiting.findIndex((item) => (this.running.get(item.engine) || 0) < limit);
      if (idx < 0) break;
      const [entry] = this.waiting.splice(idx, 1);
      started = true;
      void this.start(entry);
    }
    if (!started) this.emit();
  }

  private async start(entry: Entry<any>): Promise<void> {
    this.running.set(entry.engine, (this.running.get(entry.engine) || 0) + 1);
    this.emit();
    try {
      const value = await entry.run(entry.controller.signal);
      this.settle(entry, value);
    } catch (error) {
      this.settle(entry, undefined, error);
    } finally {
      this.inflight.delete(entry.key);
      this.running.set(entry.engine, Math.max(0, (this.running.get(entry.engine) || 1) - 1));
      this.pump();
    }
  }

  /** 停掉某个 key 的任务（还没开始就出队，开始了就中止）。 */
  cancel(key: string): void {
    const entry = this.inflight.get(key);
    if (!entry) return;
    if (this.waiting.includes(entry)) {
      this.remove(entry);
      return;
    }
    entry.controller.abort(new DOMException('已取消', 'AbortError'));
  }

  cancelAll(): void {
    for (const entry of [...this.waiting]) this.remove(entry);
    for (const entry of this.inflight.values()) entry.controller.abort(new DOMException('已取消', 'AbortError'));
    this.emit();
  }

  stats(): QueueStats {
    let running = 0;
    const byEngine: Record<string, number> = {};
    for (const [engine, count] of this.running) {
      byEngine[engine] = count;
      running += count;
    }
    return { running, waiting: this.waiting.length, byEngine };
  }

  onChange(fn: (stats: QueueStats) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const stats = this.stats();
    for (const fn of this.listeners) {
      try {
        fn(stats);
      } catch {
        /* ignore */
      }
    }
  }
}

export const queue = new VoiceQueue();
