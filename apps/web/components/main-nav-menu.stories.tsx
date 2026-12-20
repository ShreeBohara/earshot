import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { MainNavMenu } from "./main-nav-menu";

/**
 * The header's menu for the pages it has no room for (Phase 7 WP4). The header gives each link the
 * width it shows from; here every link is in the menu, as below 640 px.
 */
const meta = {
  title: "Web/Header/MainNavMenu",
  component: MainNavMenu,
  decorators: [
    (Story) => (
      <div className="flex min-h-64 justify-end">
        <Story />
      </div>
    ),
    bothThemes,
  ],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: {
    links: [
      { href: "/home", label: "Home" },
      { href: "/accounts", label: "Accounts" },
      { href: "/commitments", label: "Commitments" },
      { href: "/demo", label: "Replay demo" },
    ],
  },
} satisfies Meta<typeof MainNavMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Closed: one button, named for what it holds, that says it's collapsed. */
export const Closed: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const button = panel.getByRole("button", { name: "More pages" });
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(panel.queryByRole("link", { name: "Accounts" })).toBeNull();
  },
};

/**
 * Open: focus moves to the first link, the links are a list, and Escape closes it and puts focus
 * back on the button.
 */
export const Open: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const button = panel.getByRole("button", { name: "More pages" });
    await userEvent.click(button);
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(panel.getByRole("link", { name: "Home" })).toHaveFocus();
    await expect(panel.getAllByRole("listitem")).toHaveLength(4);
    await userEvent.keyboard("{Escape}");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).toHaveFocus();
    await userEvent.click(button);
    const dark = within(themePanel(canvasElement, "dark"));
    await userEvent.click(dark.getByRole("button", { name: "More pages" }));
  },
};
