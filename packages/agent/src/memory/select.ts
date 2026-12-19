// The memory reader's context (Phase 7 WP1; ADR 0057): which of an account's turns the model
// reads. Plain full context first. The account's turns recorded by the question's instant
// (`timelineAt`), all of them, oldest first, while their estimated tokens fit the budget. Past it,
// the most recent turns take up to half the budget, older turns ranked by BM25 on the question
// (`lexicalRank`) take what fits of the rest, and any room left goes to the next most recent
// turns. The selection goes back in time order, because the prompt labels turns oldest first.
// Pure: no I/O, no clock.
import { lexicalRank, type TimelineSource, timelineAt } from "@earshot/understanding/timeline";

/**
 * The turns' share of a prompt, in estimated tokens. About 170 turns of 140 characters. It keeps a
 * question cheap on either model, and the whole request, with the instructions, the tool and the
 * answer, inside Groq's free tier of 8,000 tokens a minute. v1's histories never reach it.
 */
export const MEMORY_CONTEXT_BUDGET_TOKENS = 6_000;

/** What a turn costs beyond its words: its label line and the blank line after it. */
export const MEMORY_TURN_OVERHEAD_TOKENS = 12;

/** The share of an overflowing budget the most recent turns may take before BM25 picks. */
export const MEMORY_RECENT_SHARE = 0.5;

/** Estimated tokens for a text: its characters ÷ 4, rounded up. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** One turn's estimated tokens in the prompt. */
export function turnTokens(turn: Pick<TimelineSource, "text">): number {
  return estimateTokens(turn.text) + MEMORY_TURN_OVERHEAD_TOKENS;
}

export interface ContextInput {
  readonly sources: readonly TimelineSource[];
  readonly accountId: string;
  readonly asOf: string;
  readonly question: string;
  /** The budget in estimated tokens; `MEMORY_CONTEXT_BUDGET_TOKENS` by default. */
  readonly budgetTokens?: number;
}

export interface ContextSelection {
  /** The turns the model reads, oldest first (`timelineAt`'s order). */
  readonly turns: readonly TimelineSource[];
  /** The account's turns recorded by the question's instant. */
  readonly eligible: number;
  /** True when those turns outgrew the budget, so older ones were chosen by BM25. */
  readonly overflow: boolean;
  /** The selected turns' estimated tokens. */
  readonly tokens: number;
}

/** Chooses the turns for a question: all of them within the budget, else recent ones and BM25's. */
export function selectContext(input: ContextInput): ContextSelection {
  const budget = input.budgetTokens ?? MEMORY_CONTEXT_BUDGET_TOKENS;
  if (!Number.isFinite(budget) || budget <= 0) throw new RangeError("the budget must be positive");
  const eligible = timelineAt(input.sources, input.accountId, input.asOf);
  const costs = eligible.map(turnTokens);
  const total = costs.reduce((sum, cost) => sum + cost, 0);
  if (total <= budget) {
    return { turns: eligible, eligible: eligible.length, overflow: false, tokens: total };
  }

  const chosen = new Set<number>();
  let used = 0;
  const take = (index: number, limit: number): boolean => {
    const cost = costs[index] ?? 0;
    if (chosen.has(index) || used + cost > limit) return false;
    chosen.add(index);
    used += cost;
    return true;
  };
  // The most recent turns, newest first, until the next one would pass the recent share.
  const recentLimit = Math.floor(budget * MEMORY_RECENT_SHARE);
  let oldestRecent = eligible.length;
  for (let index = eligible.length - 1; index >= 0; index--) {
    if (!take(index, recentLimit)) break;
    oldestRecent = index;
  }
  // Older turns by BM25 on the question, ranked among every eligible turn.
  const position = new Map(eligible.map((turn, index) => [turn.id, index]));
  for (const id of lexicalRank(eligible, input.question)) {
    const index = position.get(id);
    if (index !== undefined && index < oldestRecent) take(index, budget);
  }
  // Room left: the next most recent turns.
  for (let index = oldestRecent - 1; index >= 0; index--) take(index, budget);

  const turns = eligible.filter((_, index) => chosen.has(index));
  return { turns, eligible: eligible.length, overflow: true, tokens: used };
}
