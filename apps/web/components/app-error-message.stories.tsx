import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import { AppErrorMessage } from "./app-error-message";

const meta = {
  title: "Web/Pages/AppErrorMessage",
  component: AppErrorMessage,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: {
    error: Object.assign(new Error("password=made-up"), { digest: "2993024123" }),
    retry: fn(),
  },
} satisfies Meta<typeof AppErrorMessage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The number is all it says about the error. */
export const Default: Story = {
  play: async ({ args, canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByRole("alert")).toHaveTextContent("Something went wrong");
    await expect(panel.getByText("2993024123")).toBeVisible();
    await expect(panel.queryByText(/made-up/)).toBeNull();
    await expect(panel.getByRole("link", { name: "Go to Home" })).toHaveAttribute("href", "/home");
    await userEvent.click(panel.getByRole("button", { name: "Try again" }));
    await expect(args.retry).toHaveBeenCalledOnce();
  },
};

let finishTrying = () => {};

/** While it tries again it says so, and a second press does nothing. */
export const TryingAgain: Story = {
  args: {
    retry: fn(
      () =>
        new Promise<void>((resolve) => {
          finishTrying = resolve;
        }),
    ),
  },
  play: async ({ args, canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await userEvent.click(panel.getByRole("button", { name: "Try again" }));
    const button = await panel.findByRole("button", { name: "Trying again…" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveFocus();
    await userEvent.click(button);
    await expect(args.retry).toHaveBeenCalledOnce();
    // React holds up every other transition until this one ends, the next story's too.
    finishTrying();
    await expect(await panel.findByRole("button", { name: "Try again" })).toBeVisible();
  },
};

/** When the second try fails too, React makes the message anew, and the keyboard stays on it. */
export const FailsAgain: Story = {
  render: function Render(args) {
    const [tries, setTries] = useState(0);
    return <AppErrorMessage key={tries} {...args} retry={() => setTries(tries + 1)} />;
  },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const before = panel.getByRole("button", { name: "Try again" });
    await userEvent.click(before);
    const after = await panel.findByRole("button", { name: "Try again" });
    await expect(after).not.toBe(before);
    await expect(after).toHaveFocus();
  },
};
