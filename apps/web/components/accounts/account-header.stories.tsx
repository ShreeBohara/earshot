import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { AccountHeader } from "./account-header";
import { ACME, BARE } from "./fixtures";

const meta = {
  title: "Web/Accounts/AccountHeader",
  component: AccountHeader,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { account: ACME },
} satisfies Meta<typeof AccountHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The stage from an approved debrief, the amount changed in the CRM since, the close date as the
 * CRM holds it; a closed deal below.
 */
export const Provenance: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByText(/^from your debrief on\b/)).toBeVisible();
    await expect(panel.getByText(/^changed in the CRM on\b/)).toBeVisible();
    await expect(panel.getByText("from the CRM", { exact: true })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Other deals" })).toBeVisible();
    await expect(panel.getByRole("link", { name: "Start a debrief" })).toHaveAttribute(
      "href",
      `/capture?account=${ACME.id}`,
    );
  },
};

/** A changed field's history, newest first, behind its disclosure. */
export const History: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const trigger = panel.getByRole("button", { name: "Amount History (2)" });
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(trigger);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(panel.getByText("$9,500 → $10,450")).toBeVisible();
  },
};

/** An account with nothing but its name: no facts, no deals. */
export const Bare: Story = { args: { account: BARE } };
