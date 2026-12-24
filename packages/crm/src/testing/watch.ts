// The edge Worker's `WatchDO` on the engine's clock (docs/adr/0075): the same code, over a store in
// memory, with the engine's tasks for its alarm. As in a Durable Object, there's one alarm, a later
// booking replaces it, and one check runs at a time.
import {
  markActive,
  runWatch,
  type WatchCheck,
  type Watched,
  type WatchStore,
} from "../outbox/watch";
import type { WorkflowEngine } from "./engine";

export class MemoryWatch implements WatchStore {
  readonly #engine: Pick<WorkflowEngine<unknown>, "now" | "sleep" | "spawn">;
  readonly #check: WatchCheck;
  #watched: Watched = {};
  #next: number | null = null;
  #booking = 0;
  #checking = false;
  /** When each check started. */
  readonly checks: Date[] = [];
  /** What the checks that failed threw. */
  readonly errors: unknown[] = [];

  constructor(engine: Pick<WorkflowEngine<unknown>, "now" | "sleep" | "spawn">, check: WatchCheck) {
    this.#engine = engine;
    this.#check = check;
  }

  /** Nothing is watched, and no check is due. */
  get asleep(): boolean {
    return this.#next === null && Object.keys(this.#watched).length === 0;
  }

  /** A signed-in request in a workspace, or a seal that made it jobs. */
  active(workspaceId: string): Promise<void> {
    return markActive(this, workspaceId, this.#engine.now().getTime());
  }

  async read(): Promise<Watched> {
    return this.#watched;
  }

  async next(): Promise<number | null> {
    return this.#next;
  }

  async write(watched: Watched, next: number | null): Promise<void> {
    this.#watched = watched;
    if (next === this.#next) return;
    this.#next = next;
    const booking = ++this.#booking;
    if (next === null) return;
    const wait = Math.max(0, next - this.#engine.now().getTime());
    this.#engine.spawn(`check ${booking}`, () => this.#alarm(booking), wait);
  }

  async #alarm(booking: number): Promise<void> {
    while (this.#checking) await this.#engine.sleep(100);
    if (booking !== this.#booking) return;
    this.#next = null;
    this.#checking = true;
    this.checks.push(this.#engine.now());
    try {
      await runWatch(this, this.#check, () => this.#engine.now().getTime());
    } catch (error) {
      this.errors.push(error);
    } finally {
      this.#checking = false;
    }
  }
}
