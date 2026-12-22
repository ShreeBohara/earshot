import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { TalkModePicker } from "./talk-mode-picker";

const meta = {
  title: "Web/Capture/TalkModePicker",
  component: TalkModePicker,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { value: "push_to_talk", onChange: fn() },
} satisfies Meta<typeof TalkModePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The first visit's default. The words under it say when Earshot listens. */
export const HoldToTalk: Story = {
  play: async ({ args, canvasElement }) => {
    const group = within(themePanel(canvasElement)).getByRole("group", {
      name: "How do you want to talk?",
    });
    const hold = within(group).getByRole("radio", { name: "Hold to talk" });
    await expect(hold).toBeChecked();
    await expect(hold).toHaveAccessibleDescription(
      "Earshot listens only while you hold the button or Space.",
    );
    await userEvent.click(within(group).getByText("Hands-free"));
    await expect(args.onChange).toHaveBeenCalledWith("hands_free");
  },
};

/** The last debrief here was hands-free, so this one will be, and it says so before Start. */
export const HandsFree: Story = {
  args: { value: "hands_free" },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByRole("radio", { name: "Hands-free" })).toBeChecked();
    await expect(panel.getByText("Earshot listens from the moment you start.")).toBeVisible();
    await expect(
      panel.getByText("Earshot listens only while you hold the button or Space."),
    ).not.toBeVisible();
  },
};

/** While a debrief starts. */
export const Disabled: Story = { args: { value: "hands_free", disabled: true } };
