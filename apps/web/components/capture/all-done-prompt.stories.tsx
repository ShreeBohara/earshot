import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import { AllDonePrompt, AllDoneStatus } from "./all-done-prompt";

const meta = {
  title: "Web/Capture/AllDonePrompt",
  component: AllDonePrompt,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: {
    allDone: { reason: "said", paused: false, heardAnything: true },
    onEnd: fn(),
    onContinue: fn(),
  },
} satisfies Meta<typeof AllDonePrompt>;

export default meta;
type Story = StoryObj<typeof meta>;

/** "That's everything": ending is the main button, and Earshot still listens. */
export const SaidDone: Story = {
  play: async ({ args, canvasElement }) => {
    const prompt = within(
      within(themePanel(canvasElement)).getByRole("region", { name: "All done?" }),
    );
    const buttons = prompt.getAllByRole("button");
    await expect(buttons.map((button) => button.textContent)).toEqual(["End debrief", "Not yet"]);
    await userEvent.click(prompt.getByRole("button", { name: "Not yet" }));
    await expect(args.onContinue).toHaveBeenCalledTimes(1);
    await expect(args.onEnd).not.toHaveBeenCalled();
    await userEvent.click(prompt.getByRole("button", { name: "End debrief" }));
    await expect(args.onEnd).toHaveBeenCalledTimes(1);
  },
};

/** Half a minute with nothing heard. */
export const Quiet: Story = {
  args: { allDone: { reason: "quiet", paused: false, heardAnything: true } },
};

/** Listening paused itself: one click or Space carries on. */
export const ListeningPaused: Story = {
  args: { allDone: { reason: "quiet", paused: true, heardAnything: true } },
  play: async ({ args, canvasElement }) => {
    const prompt = within(themePanel(canvasElement));
    await expect(prompt.getByText(/Earshot stopped listening/)).toBeVisible();
    const goOn = prompt.getByRole("button", { name: "Keep listening" });
    await expect(goOn).toHaveAttribute("aria-keyshortcuts", "Space");
    await userEvent.click(goOn);
    await expect(args.onContinue).toHaveBeenCalledTimes(1);
  },
};

/** Paused before a word was said: going on is the main button, since there's nothing to end. */
export const NothingHeard: Story = {
  args: { allDone: { reason: "quiet", paused: true, heardAnything: false } },
  play: async ({ canvasElement }) => {
    const buttons = within(themePanel(canvasElement)).getAllByRole("button");
    await expect(buttons.map((button) => button.textContent)).toEqual([
      "Keep listening",
      "End debrief",
    ]);
  },
};

/** At a phone's width the buttons share the row under the words. */
export const Phone: Story = {
  render: (args) => (
    <div className="max-w-80">
      <AllDonePrompt {...args} />
    </div>
  ),
};

/** What a screen reader hears: the live region is there from the start, empty until the question. */
export const Announced: Story = {
  render: function Announced(args) {
    const [asked, setAsked] = useState(false);
    return (
      <>
        <AllDoneStatus allDone={asked ? args.allDone : null} keys="screen" />
        <button type="button" onClick={() => setAsked(true)}>
          Go quiet
        </button>
        {asked ? <AllDonePrompt {...args} /> : null}
      </>
    );
  },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const status = panel.getByRole("status");
    await expect(status).toBeEmptyDOMElement();
    const trigger = panel.getByRole("button", { name: "Go quiet" });
    await userEvent.click(trigger);
    await expect(status).toHaveTextContent(
      "All done? End the debrief, or just keep talking. Press Space for not yet, or Escape to end the debrief.",
    );
    await expect(trigger).toHaveFocus(); // asking never takes the focus
  },
};
