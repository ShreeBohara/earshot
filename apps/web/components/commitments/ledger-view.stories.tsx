import { Toaster } from "@earshot/ui/components/toast";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import type { CommitmentChange } from "@/lib/commitments/client";
import {
  ACME_LEDGER,
  ALL,
  ASSUMED,
  CANCELLED,
  KEPT,
  ledgerOf,
  MISSED,
  NO_RATES,
  OVERDUE,
  sendLocally,
  THIS_WEEK,
} from "./fixtures";
import { LedgerView } from "./ledger-view";

/** What the ledger sent, in order. */
const sent: [string, CommitmentChange][] = [];
const send = async (id: string, change: CommitmentChange) => {
  sent.push([id, change]);
  return sendLocally(id, change);
};

const meta = {
  title: "Web/Commitments/LedgerView",
  component: LedgerView,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <Toaster>
        <div className="mx-auto w-full max-w-3xl pb-40">
          <Story />
        </div>
      </Toaster>
    ),
  ],
  args: { ledger: ledgerOf(ALL), send, now: () => "2026-12-19T15:00:00.000Z" },
} satisfies Meta<typeof LedgerView>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Mine: the kept rates, the tabs with their open counts, then Overdue, This week, Later, and No
 * date, each soonest first, and Done collapsed. One row is in the tab order.
 */
export const Mine: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { name: "Mine 5 open", selected: true })).toBeVisible();
    for (const name of ["Overdue", "This week", "Later", "No date"]) {
      await expect(canvas.getByRole("region", { name: new RegExp(`^${name}`) })).toBeVisible();
    }
    const rows = canvas.getAllByRole("article");
    await expect(rows).toHaveLength(5);
    await expect(rows[0]).toHaveAccessibleName(OVERDUE.text);
    await expect(rows[0]).toHaveAttribute("tabindex", "0");
    await expect(rows[1]).toHaveAttribute("tabindex", "-1");
    const done = canvas.getByRole("button", { name: /^Done/ });
    await expect(done).toHaveAttribute("aria-expanded", "false");
  },
};

export const MineDark: Story = { ...Mine, name: "Mine (dark)", globals: { theme: "dark" } };

/** Theirs: the customers' promises. */
export const Theirs: Story = { args: { initialTab: "theirs" } };

export const TheirsDark: Story = { ...Theirs, name: "Theirs (dark)", globals: { theme: "dark" } };

/** All, with Done open: kept, missed, and cancelled, latest changed first, each with Reopen. */
export const AllWithDone: Story = {
  args: { initialTab: "all", doneOpen: true },
  play: async ({ canvas }) => {
    const done = canvas.getByRole("button", { name: /^Done/ });
    await expect(done).toHaveAttribute("aria-expanded", "true");
    for (const row of [CANCELLED, MISSED, KEPT]) {
      await expect(canvas.getByRole("article", { name: row.text })).toBeVisible();
    }
    await expect(canvas.getAllByRole("button", { name: "Reopen" })).toHaveLength(3);
  },
};

export const AllWithDoneDark: Story = {
  ...AllWithDone,
  name: "All with Done (dark)",
  globals: { theme: "dark" },
};

/** Nothing promised yet: where commitments come from, and the way there. */
export const Empty: Story = {
  args: { ledger: ledgerOf([], { rates: NO_RATES }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Nothing promised yet" })).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Open the inbox" })).toBeVisible();
  },
};

export const EmptyDark: Story = { ...Empty, name: "Empty (dark)", globals: { theme: "dark" } };

/** Everything done: nothing open, and Done holds the rest. */
export const AllDone: Story = {
  args: { ledger: ledgerOf([KEPT, MISSED, CANCELLED]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Everything’s done" })).toBeVisible();
  },
};

/** Filtered to an account (`?account=`), with the way back to all of them. */
export const OneAccount: Story = {
  args: { ledger: ACME_LEDGER, initialTab: "all" },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/Showing commitments on/)).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Show all" })).toBeVisible();
  },
};

/** `?account=` names no account in the workspace: all of them, and a note saying so. */
export const UnknownAccount: Story = {
  args: { ledger: ledgerOf(ALL, { accountMissing: true }) },
};

/**
 * The keys, in the list: j moves, x marks the row kept and focus moves to the next open row, one
 * polite message says so with Undo, u puts it back and focuses it, and m marks it missed.
 */
export const Keyboard: Story = {
  play: async ({ canvas }) => {
    sent.length = 0;
    const row = (name: string) => canvas.getByRole("article", { name });
    row(OVERDUE.text).focus();
    await userEvent.keyboard("j");
    await expect(row(ASSUMED.text)).toHaveFocus();
    await userEvent.keyboard("j");
    await expect(row(THIS_WEEK.text)).toHaveFocus();
    await userEvent.keyboard("kk");
    await expect(row(OVERDUE.text)).toHaveFocus();
    await userEvent.keyboard("x");
    await waitFor(() => expect(canvas.queryByRole("article", { name: OVERDUE.text })).toBeNull());
    await expect(row(ASSUMED.text)).toHaveFocus();
    await expect(await screen.findByText(`Marked kept: ${OVERDUE.text}`)).toBeVisible();
    await waitFor(() => expect(sent).toEqual([[OVERDUE.id, { status: "kept" }]]));
    await expect(canvas.getByRole("tab", { name: "Mine 4 open" })).toBeVisible();

    await userEvent.keyboard("u");
    await waitFor(() => expect(row(OVERDUE.text)).toHaveFocus());
    await waitFor(() => expect(sent).toHaveLength(2));
    await expect(sent[1]).toEqual([OVERDUE.id, { status: "open" }]);

    await userEvent.keyboard("m");
    await waitFor(() => expect(sent).toHaveLength(3));
    await expect(sent[2]).toEqual([OVERDUE.id, { status: "missed" }]);
    await expect(row(ASSUMED.text)).toHaveFocus();
    const toast = await screen.findByText(`Marked missed: ${OVERDUE.text}`);
    await userEvent.click(
      within(toast.closest("[data-slot=toast]") ?? document.body).getByRole("button", {
        name: "Undo",
      }),
    );
    await waitFor(() => expect(row(OVERDUE.text)).toHaveFocus());
  },
};
