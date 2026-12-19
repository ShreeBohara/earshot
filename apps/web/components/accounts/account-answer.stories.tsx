import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { AccountAnswer } from "./account-ask";
import { ABSTAINED, ANSWERED, DERIVED, FAILED, TURN_CHECKINS } from "./fixtures";

const meta = {
  title: "Web/Accounts/AccountAnswer",
  component: AccountAnswer,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { view: ANSWERED, onShow: fn() },
} satisfies Meta<typeof AccountAnswer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The answer, beside the cited turn's quoted words and time; the button shows the turn. */
export const Answered: Story = {
  play: async ({ args, canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByRole("list", { name: "Quoted turns" })).toBeVisible();
    await userEvent.click(panel.getByRole("button", { name: "Show in timeline" }));
    await expect(args.onShow).toHaveBeenCalledWith(TURN_CHECKINS);
  },
};

/** Computed from two quoted figures: marked derived. */
export const Derived: Story = { args: { view: DERIVED } };

/** The debriefs don't say: Earshot says it can't find it, and quotes nothing. */
export const Abstained: Story = {
  args: { view: ABSTAINED },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByText("Earshot can’t find this in your debriefs.")).toBeVisible();
    await expect(panel.queryByRole("list")).toBeNull();
  },
};

/** The call failed: why, in fixed words. */
export const Failed: Story = { args: { view: FAILED } };
