import { Button } from "@earshot/ui/components/button";
import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { AccountsList } from "./accounts-list";
import {
  ACCOUNT_LIST,
  EMPTY_LIST,
  HARBOR_MATCHES,
  LIST_WITHOUT_DEBRIEFS,
  TRUNCATED_LIST,
} from "./fixtures";
import type { SearchAccounts } from "./use-account-search";

/** The samples button as the page passes it; the story's does nothing. */
const samples = (
  <Button size="sm" type="button">
    Load sample account histories
  </Button>
);

/** The search past the list, as the route answers "harbor"; nothing for any other query. */
const searchHarbor: SearchAccounts = async (query) =>
  query === "harbor" ? HARBOR_MATCHES : { accounts: [], more: false };

/** The search past the list, failing as the route does when it can't answer. */
const searchFails: SearchAccounts = async () => null;

/** A search the list never makes while it holds every company: the play functions check. */
const searchNever: SearchAccounts = async () => {
  throw new Error("the list holds every company: no search past it");
};

/** Longer than the search's pause in typing: by then, any search past the list has started. */
const pastThePause = () => new Promise((resolve) => setTimeout(resolve, 400));

const meta = {
  title: "Web/Accounts/AccountsList",
  component: AccountsList,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { list: ACCOUNT_LIST, samples, searchPast: fn(searchNever) },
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

/**
 * Typing filters the rows, by name or domain; no match says so in the list's place. The list
 * holds every company, so nothing searches past it.
 */
export const Searching: Story = {
  play: async ({ canvasElement, args }) => {
    const panel = within(themePanel(canvasElement));
    const search = panel.getByRole("searchbox", { name: "Search accounts" });
    await userEvent.type(search, "harbor");
    await expect(panel.getAllByRole("link")).toHaveLength(1);
    await expect(panel.getByRole("status")).toHaveTextContent("Showing 1 of 5 accounts");
    await userEvent.clear(search);
    await userEvent.type(search, "zebra");
    await expect(panel.queryAllByRole("link")).toHaveLength(0);
    await expect(panel.getByText("No account matches “zebra”.")).toBeVisible();
    await pastThePause();
    await expect(args.searchPast).not.toHaveBeenCalled();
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

/**
 * More companies than the list holds: the count says how many, and a pause in typing searches the
 * rest. The list's own match comes first; the companies only the search found follow it, each a
 * link to its page.
 */
export const ServerResults: Story = {
  args: { list: TRUNCATED_LIST, searchPast: fn(searchHarbor) },
  play: async ({ canvasElement, args }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByRole("status")).toHaveTextContent(
      "Showing 5 of 1,240 accounts; search finds the rest.",
    );
    await userEvent.type(panel.getByRole("searchbox", { name: "Search accounts" }), "harbor");
    const more = await panel.findByRole("list", { name: "More companies that match" });
    const found = within(more).getAllByRole("link");
    await expect(found).toHaveLength(2);
    await expect(found[0]).toHaveAccessibleName(
      /^Harbor Lights Logistics ?, harbor-lights\.example ?\./,
    );
    await expect(found[0]).toHaveAttribute("href", `/accounts/${HARBOR_MATCHES.accounts[0]?.id}`);
    await expect(found[1]).toHaveAccessibleName(/^Harborside Dental ?\./);
    await expect(panel.getAllByRole("link")).toHaveLength(3);
    await expect(panel.getByRole("status")).toHaveTextContent("Showing 3 of 1,240 accounts");
    // Once typing paused: the whole query, not each keystroke's.
    await expect(args.searchPast).toHaveBeenLastCalledWith("harbor", expect.any(AbortSignal));
  },
};

/** The search past the list failed: the count says so, and the list's own matches stay. */
export const ServerSearchFailed: Story = {
  args: { list: TRUNCATED_LIST, searchPast: fn(searchFails) },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await userEvent.type(panel.getByRole("searchbox", { name: "Search accounts" }), "harbor");
    await expect(
      await panel.findByText("Showing 1 of 1,240 accounts. Couldn’t search the rest; try again."),
    ).toBeVisible();
    await expect(panel.getAllByRole("link")).toHaveLength(1);
    await expect(panel.queryByRole("list", { name: "More companies that match" })).toBeNull();
  },
};
