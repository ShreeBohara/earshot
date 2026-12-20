import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { CalendarFeedRow } from "./feed-row";
import { FAILING, NOW, SAMPLE, SYNCED, SYNCING, TRUNCATED, UPLOAD } from "./fixtures";

const meta = {
  title: "Web/Calendar/CalendarFeedRow",
  component: CalendarFeedRow,
  decorators: [
    (Story) => (
      <ul className="max-w-2xl divide-y rounded-xl border bg-card text-card-foreground">
        <Story />
      </ul>
    ),
    bothThemes,
  ],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { feed: SYNCED, now: NOW, onRemove: fn(async (): Promise<string | null> => null) },
} satisfies Meta<typeof CalendarFeedRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A calendar address: only its host, never the address itself, and when it last synced. */
export const Synced: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByRole("heading", { name: "calendar.google.com/….ics" })).toBeVisible();
    await expect(panel.getByText("Calendar address · Synced 4 minutes ago")).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Remove calendar.google.com/….ics" }),
    ).toBeVisible();
  },
};

/** The last read failed: fixed words with the status code, never what the server said. */
export const Failing: Story = {
  args: { feed: FAILING },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByText("The address answered with an error (404).")).toBeVisible();
    await expect(panel.getByText("Calendar address · Last synced yesterday")).toBeVisible();
  },
};

/** Just added: its first read is under way. */
export const Syncing: Story = { args: { feed: SYNCING } };

/** More meetings in the next two weeks than Earshot keeps: it says which it kept. */
export const Truncated: Story = { args: { feed: TRUNCATED } };

/** An uploaded file, read once. */
export const Upload: Story = { args: { feed: UPLOAD } };

/** The sample calendar. */
export const Sample: Story = { args: { feed: SAMPLE } };

/**
 * Remove asks first, in place, and says the meetings go too. Keep is focused; Escape (or Keep)
 * puts it away and focus back on Remove.
 */
export const ConfirmRemove: Story = {
  play: async ({ canvasElement, args }) => {
    const panel = within(themePanel(canvasElement));
    const remove = panel.getByRole("button", { name: "Remove calendar.google.com/….ics" });
    await userEvent.click(remove);
    const confirm = panel.getByRole("group", { name: "Confirm removal" });
    await expect(
      within(confirm).getByText("Remove this calendar? Its meetings are removed from Earshot too."),
    ).toBeVisible();
    await expect(within(confirm).getByRole("button", { name: "Keep calendar" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(panel.queryByRole("group", { name: "Confirm removal" })).toBeNull();
    await waitFor(() =>
      expect(panel.getByRole("button", { name: "Remove calendar.google.com/….ics" })).toHaveFocus(),
    );
    await userEvent.click(panel.getByRole("button", { name: "Remove calendar.google.com/….ics" }));
    await userEvent.click(panel.getByRole("button", { name: "Remove calendar" }));
    await expect(args.onRemove).toHaveBeenCalledWith(SYNCED.id);
  },
};

/** The removal failed: why, in the confirmation, which stays open to try again. */
export const RemoveFailed: Story = {
  args: { onRemove: fn(async () => "Earshot couldn’t remove the calendar. Try again.") },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await userEvent.click(panel.getByRole("button", { name: "Remove calendar.google.com/….ics" }));
    await userEvent.click(panel.getByRole("button", { name: "Remove calendar" }));
    await expect(await panel.findByRole("alert")).toHaveTextContent(
      "Earshot couldn’t remove the calendar. Try again.",
    );
  },
};
