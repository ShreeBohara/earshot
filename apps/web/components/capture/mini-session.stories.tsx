import { staticLevels } from "@earshot/ui/components/orb";
import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { MiniSession } from "./mini-session";

const meta = {
  title: "Web/Capture/MiniSession",
  component: MiniSession,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: {
    levels: staticLevels({ mic: 0.35, agent: 0 }),
    status: "Ready: hold to talk",
    lastLine: "I need to send Dana the pricing breakdown by Thursday.",
    proposalCount: 3,
    mode: "push_to_talk",
    pressed: false,
    listening: "ready",
    suspended: false,
    fixed: false,
    onPress: fn(),
    onRelease: fn(),
    onResume: fn(),
    onEnd: fn(),
  },
} satisfies Meta<typeof MiniSession>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Docked while the rep browses: the last line, the count, push-to-talk, Open, and End. */
export const Docked: Story = {
  play: async ({ canvasElement }) => {
    const bar = within(themePanel(canvasElement)).getByRole("complementary", {
      name: "Debrief in progress",
    });
    await expect(within(bar).getByRole("button", { name: "Push to talk" })).toBeVisible();
    await expect(within(bar).getByRole("link", { name: "Open" })).toHaveAttribute(
      "href",
      "/capture",
    );
    await expect(within(bar).getByText("3")).toBeInTheDocument();
  },
};

/** Started with an account chosen: its name beside the status. */
export const WithAccount: Story = {
  args: { account: "Coastal Power Systems" },
  play: async ({ canvasElement }) => {
    await expect(
      within(themePanel(canvasElement)).getByText("Ready: hold to talk · Coastal Power Systems"),
    ).toBeVisible();
  },
};

export const Listening: Story = { args: { pressed: true, status: "Listening" } };

/** iOS home-screen app after navigating: WebKit stopped the mic, so the bar offers Resume. */
export const PausedByNavigation: Story = {
  args: { suspended: true, status: "Paused", listening: "off" },
};

/** Hands-free went quiet and stopped listening: End is the main button, Resume beside it. */
export const AllDone: Story = {
  args: {
    allDone: true,
    suspended: true,
    listening: "off",
    mode: "hands_free",
    status: "Not listening",
    lastLine: "That's everything.",
  },
  play: async ({ args, canvasElement }) => {
    const bar = within(themePanel(canvasElement));
    await expect(bar.getByText("All done? · Not listening")).toBeVisible();
    await userEvent.click(bar.getByRole("button", { name: "Resume" }));
    await expect(args.onResume).toHaveBeenCalledTimes(1);
    await userEvent.click(bar.getByRole("button", { name: "End" }));
    await expect(args.onEnd).toHaveBeenCalledTimes(1);
  },
};

export const NothingSaidYet: Story = { args: { lastLine: null, proposalCount: 0 } };
