import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, within } from "storybook/test";
import { AccountAsk } from "./account-ask";
import { ACME_ID } from "./fixtures";

const meta = {
  title: "Web/Accounts/AccountAsk",
  component: AccountAsk,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: {
    accountId: ACME_ID,
    accountName: "Acme Dynamics",
    sources: [],
    asOf: "2027-02-24T00:00:00.000Z",
    scripted: false,
    onShow: fn(),
  },
} satisfies Meta<typeof AccountAsk>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No key on this device: a line to Settings → Keys, and no box to type into. */
export const NoKey: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(await panel.findByRole("link", { name: "Settings → Keys" })).toHaveAttribute(
      "href",
      "/settings/keys",
    );
    await expect(panel.queryByRole("textbox")).toBeNull();
  },
};

/** A model to ask (here the offline scripted one): the question box, and / to reach it. */
export const Form: Story = {
  args: { scripted: true },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const box = panel.getByRole("textbox", { name: "Question" });
    await expect(box).toHaveAttribute("aria-keyshortcuts", "/");
    await expect(box).toHaveAttribute("maxlength", "2000");
    await expect(
      panel.getByText("Answers with Scripted model (offline test double, no key)."),
    ).toBeVisible();
  },
};
