import { Button } from "@earshot/ui/components/button";
import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { AccountsList } from "./accounts-list";
import { ACCOUNT_LIST, EMPTY_LIST, LIST_WITHOUT_DEBRIEFS } from "./fixtures";

/** The samples button as the page passes it; the story's does nothing. */
const samples = (
  <Button size="sm" type="button">
    Load sample account histories
  </Button>
);

const meta = {
  title: "Web/Accounts/AccountsList",
  component: AccountsList,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { list: ACCOUNT_LIST, samples },
} satisfies Meta<typeof AccountsList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Most recent activity first, every row one link, named by what it shows. */
export const List: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const links = panel.getAllByRole("link");
    await expect(links).toHaveLength(ACCOUNT_LIST.accounts.length);
    await expect(links[1]).toHaveAccessibleName(/^Acme Dynamics ?, acme-dynamics\.example ?\./);
    await expect(links[1]).toHaveAttribute("href", `/accounts/${ACCOUNT_LIST.accounts[1]?.id}`);
    await expect(panel.getByRole("status")).toHaveTextContent("5 accounts");
  },
};

/** Typing filters the rows, by name or domain; no match says so in the list's place. */
export const Searching: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const search = panel.getByRole("searchbox", { name: "Search accounts" });
    await userEvent.type(search, "harbor");
    await expect(panel.getAllByRole("link")).toHaveLength(1);
    await expect(panel.getByRole("status")).toHaveTextContent("Showing 1 of 5 accounts");
    await userEvent.clear(search);
    await userEvent.type(search, "zebra");
    await expect(panel.queryAllByRole("link")).toHaveLength(0);
    await expect(panel.getByText("No account matches “zebra”.")).toBeVisible();
  },
};

/** Companies, but no debrief about any yet: the samples and a debrief, above the list. */
export const NoDebriefs: Story = { args: { list: LIST_WITHOUT_DEBRIEFS } };

/** No companies: the samples, or a debrief. */
export const Empty: Story = {
  args: { list: EMPTY_LIST },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByRole("heading", { name: "No accounts yet" })).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Load sample account histories" }),
    ).toBeVisible();
    await expect(panel.getByRole("link", { name: "Debrief a call" })).toHaveAttribute(
      "href",
      "/capture",
    );
  },
};

/** A CRM is connected: no samples to offer. */
export const EmptyWithCrm: Story = { args: { list: EMPTY_LIST, samples: null } };
