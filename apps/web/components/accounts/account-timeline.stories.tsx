import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, within } from "storybook/test";
import { AccountTimelineSection } from "./account-timeline";
import { TIMELINE, TURN_CHECKINS } from "./fixtures";

const meta = {
  title: "Web/Accounts/Timeline",
  component: AccountTimelineSection,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: {
    items: TIMELINE,
    highlighted: null,
    hasOlder: true,
    loading: false,
    error: null,
    onLoadOlder: fn(),
  },
} satisfies Meta<typeof AccountTimelineSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Debriefs newest first, the CRM's changes between them; proposals inline with their review, the
 * approved one set apart; a debrief on another account shows only its turns about this one.
 */
export const Timeline: Story = {
  play: async ({ canvasElement }) => {
    const panel = themePanel(canvasElement);
    await expect(panel.querySelectorAll("[data-slot=timeline-debrief]")).toHaveLength(3);
    await expect(panel.querySelectorAll("[data-slot=timeline-change]")).toHaveLength(2);
    await expect(panel.querySelector("[data-decided=approved]")).toHaveTextContent(
      "Approved and synced",
    );
    await expect(within(panel).getByText("A debrief on Harborview Marine")).toBeVisible();
  },
};

/** The turn a citation showed, highlighted. */
export const Highlighted: Story = {
  args: { highlighted: TURN_CHECKINS },
  play: async ({ canvasElement }) => {
    const turn = themePanel(canvasElement).querySelector("[data-highlighted=true]");
    await expect(turn).toHaveTextContent("weekly check-ins during onboarding");
  },
};

/** Older debriefs loading: the button stays focusable and says so. */
export const LoadingOlder: Story = { args: { loading: true } };

/** Older debriefs didn't load: the reason, under the button. */
export const OlderFailed: Story = {
  args: { error: "Couldn’t load older debriefs. Try again." },
};

/** No debriefs on the account yet. */
export const Empty: Story = { args: { items: [], hasOlder: false } };
