import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";
import type { CaptureAccount } from "@/lib/capture/accounts";
import { ACCOUNT_LIST, HARBOR_MATCHES } from "../accounts/fixtures";
import type { SearchAccounts } from "../accounts/use-account-search";
import { AccountPicker } from "./account-picker";

const RECENT = ACCOUNT_LIST.accounts.map(({ id, name, domain }) => ({ id, name, domain }));

const searchHarbor: SearchAccounts = async (query) =>
  query.toLowerCase().startsWith("harbor") ? HARBOR_MATCHES : { accounts: [], more: false };

/** The picker holding its choice, as the capture screen does. */
function Picker({
  initial = null,
  onChange,
  ...props
}: Omit<React.ComponentProps<typeof AccountPicker>, "value"> & {
  initial?: CaptureAccount | null;
}) {
  const [value, setValue] = useState(initial);
  return (
    <AccountPicker
      {...props}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

const meta = {
  title: "Web/Capture/AccountPicker",
  component: Picker,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: {
    recent: RECENT,
    onChange: fn(),
    search: searchHarbor,
  },
} satisfies Meta<typeof Picker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing chosen: one box, marked optional. */
export const Empty: Story = {
  play: async ({ canvasElement }) => {
    const box = within(themePanel(canvasElement)).getByRole("combobox", {
      name: "Which account was this call with?",
    });
    await expect(box).toHaveAccessibleDescription(/Leave it empty to skip\.$/);
  },
};

/** By keyboard alone: the recent accounts on opening, a search as you type, Enter, and back. */
export const ByKeyboard: Story = {
  play: async ({ args, canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const box = panel.getByRole("combobox", { name: "Which account was this call with?" });
    box.focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(await screen.findByText("Recent accounts")).toBeVisible();
    await expect(screen.getAllByRole("option")).toHaveLength(RECENT.length);
    await userEvent.keyboard("harbor");
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect(args.onChange).toHaveBeenCalledWith({
      id: HARBOR_MATCHES.accounts[1]?.id,
      name: "Harborview Marine",
    });
    const remove = await panel.findByRole("button", { name: "Remove Harborview Marine" });
    await waitFor(() => expect(remove).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        panel.getByRole("combobox", { name: "Which account was this call with?" }),
      ).toHaveFocus(),
    );
  },
};

/** Mid-search the last list stays up: a click picks its row, and Enter waits for the new one. */
export const WhileSearching: Story = {
  args: { search: () => new Promise(() => {}) },
  play: async ({ args, canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await userEvent.click(
      panel.getByRole("combobox", { name: "Which account was this call with?" }),
    );
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(RECENT.length));
    await userEvent.keyboard("harbor{Enter}");
    await expect(args.onChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("option", { name: /Atlas Freight/ }));
    await expect(args.onChange).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Atlas Freight" }),
    );
  },
};

/** The chosen account, in the box's place. */
export const Chosen: Story = {
  args: { initial: { id: RECENT[0]?.id ?? "", name: "Atlas Freight" } },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByText("Atlas Freight")).toBeVisible();
    await expect(panel.queryByRole("combobox")).toBeNull();
  },
};
