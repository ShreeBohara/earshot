import { bothThemes, bothThemesParameters } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { NO_RATES, RATES } from "./fixtures";
import { KeptRate } from "./kept-rate";

const meta = {
  title: "Web/Commitments/KeptRate",
  component: KeptRate,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { rates: RATES },
} satisfies Meta<typeof KeptRate>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Enough of the rep's to mean something (5 of 7 kept); not yet enough of the customers'. */
export const Rates: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(
      canvasElement.querySelector<HTMLElement>("[data-story-theme=light]") ?? canvasElement,
    );
    await expect(panel.getByText("71%")).toBeVisible();
    await expect(panel.getByText("5 of 7 kept, due in the last 90 days.")).toBeVisible();
    await expect(panel.getByText("Not enough yet")).toBeInTheDocument();
  },
};

/** Nothing kept or missed yet. */
export const NotEnough: Story = { args: { rates: NO_RATES } };

/** Every one kept. */
export const AllKept: Story = {
  args: {
    rates: {
      rep: { kept: 12, missed: 0, rate: 1 },
      prospect: { kept: 3, missed: 1, rate: 0.75 },
    },
  },
};
