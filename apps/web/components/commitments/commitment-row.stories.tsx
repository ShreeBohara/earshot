import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import type { PlayableSpan } from "@/lib/evidence/state";
import { CommitmentRow, type CommitmentRowActions } from "./commitment-row";
import {
  ASSUMED,
  CANCELLED,
  KEPT,
  MISSED,
  NO_DATE,
  OVERDUE,
  THEIRS,
  THIS_WEEK,
  TODAY,
} from "./fixtures";

const actions: CommitmentRowActions = {
  setStatus: () => {},
  setOwner: () => {},
  focused: () => {},
  menuFinalFocus: () => true,
};

/** The quote's clip, as a device that recorded the debrief holds it. */
const CLIP: PlayableSpan = {
  key: `${THIS_WEEK.proposalId}:text`,
  sessionId: THIS_WEEK.session.sessionId,
  audioMs: [41_000, 43_400],
  seconds: 2,
};

const meta = {
  title: "Web/Commitments/CommitmentRow",
  component: CommitmentRow,
  decorators: [
    (Story) => (
      <div className="flex max-w-2xl flex-col gap-3">
        <Story />
      </div>
    ),
    bothThemes,
  ],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: {
    commitment: THIS_WEEK,
    today: TODAY,
    active: true,
    shortcuts: true,
    actions,
    register: () => {},
    play: null,
  },
} satisfies Meta<typeof CommitmentRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Due this week: the promise, whose it is, its account and counterpart, when it's due, the rep's
 * words with a play button (this device holds the clip), and Mark kept, Missed, Cancel, and More,
 * each with its key.
 */
export const Open: Story = {
  args: { play: CLIP },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const row = panel.getByRole("article", { name: THIS_WEEK.text });
    await expect(row).toHaveAccessibleDescription("Due Wed, Dec 23, in 4 days");
    await expect(within(row).getByRole("link", { name: "Knight Logistics" })).toBeVisible();
    await expect(
      within(row).getByRole("button", { name: "Play what you said, 2 seconds" }),
    ).toBeVisible();
    await expect(within(row).getByRole("toolbar")).toBeVisible();
    await expect(row.querySelector("time")).toHaveAttribute("datetime", "2026-12-23");
  },
};

/** Overdue: a pill that says so (never color alone), and how long ago it was due. */
export const Overdue: Story = { args: { commitment: OVERDUE } };

/** The words opened: the whole turn, the quote marked in it, and when it was said. */
export const WordsOpen: Story = {
  args: { commitment: OVERDUE },
  play: async ({ canvasElement }) => {
    for (const theme of ["light", "dark"] as const) {
      const panel = within(themePanel(canvasElement, theme));
      const toggle = panel.getByRole("button", { name: "Show what was said" });
      await userEvent.click(toggle);
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
    }
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByText("I promised Bryan Reilly", { exact: false })).toBeVisible();
  },
};

/** Owner assumed: the words didn't say who promised, so the rep confirms it or moves it. */
export const AssumedOwner: Story = { args: { commitment: ASSUMED } };

/** The customer's promise. */
export const Theirs: Story = { args: { commitment: THEIRS } };

/** No due date, and no account: a new record's. */
export const NoDate: Story = { args: { commitment: NO_DATE } };

/** Kept, after its proposal was undone in the inbox: its status stays, and it says why. */
export const KeptUnbacked: Story = { args: { commitment: KEPT, active: false } };

/** Missed. Done rows offer Reopen, so undo never lives only in a toast. */
export const Missed: Story = { args: { commitment: MISSED } };

/** Cancelled, and its turn can't be read: when it was said stands in for the words. */
export const Cancelled: Story = { args: { commitment: CANCELLED } };

/** With Settings → Review's shortcuts off: the buttons show no keys. */
export const ShortcutsOff: Story = { args: { shortcuts: false } };
