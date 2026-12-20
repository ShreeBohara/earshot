"use client";

import { toast } from "@earshot/ui/components/toast";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyChange, inverseOf } from "@/lib/commitments/change";
import type { CommitmentChange, SendCommitmentChange } from "@/lib/commitments/client";
import { changedLine, LEDGER_COPY } from "@/lib/commitments/copy";
import { adjustRates } from "@/lib/commitments/rates";
import type { KeptRates, LedgerCommitment } from "@/lib/commitments/types";

/** What was last changed, for u and the toast's Undo. */
interface LastChange {
  readonly id: string;
  readonly change: CommitmentChange;
  readonly after: LedgerCommitment;
  readonly inverse: CommitmentChange;
}

/** Whether the row still shows what `last` made it: an undo of anything since would be stale. */
function stillAsChanged(row: LedgerCommitment | undefined, last: LastChange): boolean {
  if (!row) return false;
  return "status" in last.change
    ? row.status === last.after.status
    : row.owner === last.after.owner;
}

export interface LedgerState {
  /** The rows, as the rep has changed them: in the server's order. */
  readonly rows: readonly LedgerCommitment[];
  /** The kept rates, kept current as the rep marks rows. */
  readonly rates: KeptRates;
  /**
   * Changes a row: shown at once, sent, and put back if the server refuses. Returns the row before
   * and after, or null when the change changes nothing (nothing is sent).
   */
  readonly change: (
    id: string,
    change: CommitmentChange,
  ) => { readonly before: LedgerCommitment; readonly after: LedgerCommitment } | null;
  /** Undoes the last change if the row still shows it; returns its id, or null. */
  readonly undo: () => string | null;
  /** How many changes are on their way to the server. */
  readonly sending: number;
}

/**
 * The ledger's rows and kept rates on this page (Phase 7 WP4): each change shows at once and goes
 * to `PATCH /api/commitments/:id`, one at a time per row, in order; the server's answer is what
 * the row then shows, and a refusal puts back what the server last said, with an error toast. Each
 * change's toast offers Undo (`onUndone` gets the row, for focus); u does the same.
 */
export function useLedger(options: {
  readonly initial: readonly LedgerCommitment[];
  readonly initialRates: KeptRates;
  readonly today: string;
  readonly send: SendCommitmentChange;
  readonly onUndone: (id: string) => void;
  /** The time a change is stamped with until the server says; a story passes a fixed one. */
  readonly now?: () => string;
}): LedgerState {
  const { initial, initialRates, today, send } = options;
  const [rows, setRows] = useState(initial);
  const [sending, setSending] = useState(0);
  const initialById = useMemo(() => new Map(initial.map((row) => [row.id, row])), [initial]);
  const confirmed = useRef(new Map(initial.map((row) => [row.id, row])));
  const sequence = useRef(new Map<string, number>());
  const chains = useRef(new Map<string, Promise<void>>());
  const last = useRef<LastChange | null>(null);
  const lastToast = useRef<string | null>(null);
  const rowsRef = useRef(rows);
  const onUndone = useRef(options.onUndone);
  const clock = useRef(options.now);
  const now = useCallback(() => clock.current?.() ?? new Date().toISOString(), []);

  // The rows and the callbacks as of the latest render, for the handlers and the toasts' undos.
  useEffect(() => {
    rowsRef.current = rows;
    onUndone.current = options.onUndone;
    clock.current = options.now;
  });

  // A change still on its way when the tab closes would be lost: the browser asks first.
  useEffect(() => {
    if (sending === 0) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [sending]);

  const replace = useCallback((row: LedgerCommitment) => {
    setRows((current) => current.map((each) => (each.id === row.id ? row : each)));
  }, []);

  const announce = useCallback((title: string, undo?: () => void) => {
    if (lastToast.current) toast.close(lastToast.current);
    let id = "";
    id = toast.add({
      title,
      priority: "low",
      ...(undo
        ? {
            actionProps: {
              children: LEDGER_COPY.undo,
              onClick: () => {
                toast.close(id);
                undo();
              },
            },
          }
        : {}),
    });
    lastToast.current = id;
  }, []);

  const warn = useCallback((title: string) => {
    if (lastToast.current) toast.close(lastToast.current);
    lastToast.current = toast.add({ title, type: "error", priority: "high", timeout: 10_000 });
  }, []);

  /** Sends a change after the row's earlier ones, and shows what the server says. */
  const dispatch = useCallback(
    (id: string, change: CommitmentChange) => {
      const seq = (sequence.current.get(id) ?? 0) + 1;
      sequence.current.set(id, seq);
      setSending((count) => count + 1);
      const run = async () => {
        try {
          const { commitment } = await send(id, change);
          const base = confirmed.current.get(id) ?? rowsRef.current.find((row) => row.id === id);
          if (!base) return;
          const server: LedgerCommitment = {
            ...base,
            status: commitment.status,
            owner: commitment.owner,
            ownerSource: commitment.ownerSource,
            statusChangedAt: commitment.statusChangedAt,
          };
          confirmed.current.set(id, server);
          if (sequence.current.get(id) === seq) replace(server);
        } catch {
          const server = confirmed.current.get(id);
          if (server && sequence.current.get(id) === seq) replace(server);
          if (last.current?.id === id) last.current = null;
          warn(LEDGER_COPY.failed);
        } finally {
          setSending((count) => count - 1);
        }
      };
      const next = (chains.current.get(id) ?? Promise.resolve()).then(run);
      chains.current.set(id, next);
    },
    [send, replace, warn],
  );

  const undo = useCallback((): string | null => {
    const change = last.current;
    last.current = null;
    if (!change) return null;
    const row = rowsRef.current.find((each) => each.id === change.id);
    if (!row || !stillAsChanged(row, change)) return null;
    const after = applyChange(row, change.inverse, now());
    if (after === row) return null;
    replace(after);
    rowsRef.current = rowsRef.current.map((each) => (each.id === after.id ? after : each));
    dispatch(change.id, change.inverse);
    announce(changedLine(change.inverse, row, row.text));
    return change.id;
  }, [announce, dispatch, now, replace]);

  const change = useCallback(
    (id: string, next: CommitmentChange) => {
      const before = rowsRef.current.find((row) => row.id === id);
      if (!before) return null;
      const after = applyChange(before, next, now());
      if (after === before) return null;
      replace(after);
      rowsRef.current = rowsRef.current.map((each) => (each.id === id ? after : each));
      dispatch(id, next);
      const inverse = inverseOf(next, before);
      const record = inverse ? { id, change: next, after, inverse } : null;
      last.current = record;
      announce(
        changedLine(next, before, before.text),
        record
          ? () => {
              // A toast still leaving after a later change undoes nothing: Undo is the latest's.
              if (last.current !== record) return;
              const undone = undo();
              if (undone) onUndone.current(undone);
            }
          : undefined,
      );
      return { before, after };
    },
    [announce, dispatch, now, replace, undo],
  );

  // The server's rates, with each row the rep changed counted as it is now, not as it was.
  const rates = useMemo(
    () =>
      rows.reduce((counted, row) => {
        const was = initialById.get(row.id);
        return was && was !== row ? adjustRates(counted, was, row, today) : counted;
      }, initialRates),
    [rows, initialById, initialRates, today],
  );

  return { rows, rates, change, undo, sending };
}
