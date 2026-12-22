import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { PushToTalkButton } from "./push-to-talk";

const meta = {
  title: "Web/Capture/PushToTalkButton",
  component: PushToTalkButton,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { pressed: false, mode: "push_to_talk", onPress: fn(), onRelease: fn() },
} satisfies Meta<typeof PushToTalkButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Ready: hold the button (or Space) while speaking. */
export const Ready: Story = {
  play: async ({ args, canvasElement }) => {
    const button = within(themePanel(canvasElement)).getByRole("button", { name: "Push to talk" });
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toHaveAttribute("aria-keyshortcuts", "Space");
    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseLeft>]", target: button });
    await expect(args.onPress).toHaveBeenCalledTimes(1);
    await expect(args.onRelease).not.toHaveBeenCalled();
    await user.pointer({ keys: "[/MouseLeft]", target: button });
    await expect(args.onRelease).toHaveBeenCalledTimes(1);
  },
};

export const Held: Story = { args: { pressed: true } };

/** After the debrief, or with the microphone blocked: it doesn't offer a press that does nothing. */
export const Off: Story = {
  args: { listening: "off" },
  play: async ({ args, canvasElement }) => {
    const button = within(themePanel(canvasElement)).getByRole("button", { name: "Push to talk" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription("Not listening");
    await userEvent.pointer({ keys: "[MouseLeft]", target: button });
    await expect(args.onPress).not.toHaveBeenCalled();
  },
};

export const HandsFree: Story = {
  args: { mode: "hands_free" },
  play: async ({ canvasElement }) => {
    const button = within(themePanel(canvasElement)).getByRole("button", { name: "Microphone" });
    await expect(button).toHaveAccessibleDescription(
      /^Hands-free: listening\s?\. Press H for push-to-talk\.$/,
    );
  },
};

/** After a hands-free debrief the microphone is off, and the words say so. */
export const HandsFreeOff: Story = {
  args: { mode: "hands_free", listening: "off" },
  play: async ({ canvasElement }) => {
    const button = within(themePanel(canvasElement)).getByRole("button", { name: "Microphone" });
    await expect(button).toHaveAccessibleDescription("Not listening");
  },
};

/** The microphone is still starting, or `H` is switching modes. */
export const HandsFreeStarting: Story = { args: { mode: "hands_free", listening: "starting" } };

/** The speech connection dropped: what's said is kept and sent once it's back. */
export const HandsFreeReconnecting: Story = {
  args: { mode: "hands_free", listening: "reconnecting" },
};

/** The speech provider gave up. */
export const HandsFreeUnreachable: Story = {
  args: { mode: "hands_free", listening: "unreachable" },
};

/** Hands-free stopped listening after a quiet spell: one click starts it again. */
export const HandsFreePaused: Story = {
  args: { mode: "hands_free", listening: "off", onResume: fn() },
  play: async ({ args, canvasElement }) => {
    const button = within(themePanel(canvasElement)).getByRole("button", { name: "Listen again" });
    await expect(button).not.toHaveAttribute("aria-disabled");
    await userEvent.click(button);
    await expect(args.onResume).toHaveBeenCalledTimes(1);
    await expect(args.onPress).not.toHaveBeenCalled();
  },
};

/** Push-to-talk while capture is paused: the button is off, and resuming is the notice's job. */
export const PushToTalkPaused: Story = {
  args: { listening: "off", onResume: fn() },
  play: async ({ args, canvasElement }) => {
    const button = within(themePanel(canvasElement)).getByRole("button", { name: "Push to talk" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(button);
    await expect(args.onResume).not.toHaveBeenCalled();
  },
};

/** The docked bar's size: 44 px, captions hidden. */
export const Small: Story = { args: { size: "sm", hideCaption: true } };
