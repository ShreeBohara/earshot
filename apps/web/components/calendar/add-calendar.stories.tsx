import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { AddCalendar } from "./add-calendar";
import type { CalendarResult } from "./calendar-api";

const ADDED: CalendarResult = {
  ok: true,
  saved: {
    id: "01a1c6e2-0000-7000-8000-000000000101",
    meetings: 6,
    first: {
      title: "Atlas Freight: renewal check-in",
      startsAt: "2026-12-21T16:00:00.000Z",
      endsAt: "2026-12-21T16:30:00.000Z",
    },
    notice: null,
  },
};

const meta = {
  title: "Web/Calendar/AddCalendar",
  component: AddCalendar,
  decorators: [
    (Story) => (
      <div className="max-w-2xl">
        <Story />
      </div>
    ),
    bothThemes,
  ],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: {
    onAdd: fn(async () => ADDED),
    onUpload: fn(async () => ADDED),
    onSaved: fn(),
  },
} satisfies Meta<typeof AddCalendar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A private address, with where to find it in Google, Outlook and iCloud, or an .ics file. */
export const Empty: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const field = panel.getByRole("textbox", { name: "Private calendar address" });
    await expect(field).toHaveAccessibleDescription(
      expect.stringContaining("Secret address in iCal format"),
    );
    await expect(panel.getByRole("button", { name: "Choose an .ics file" })).toBeVisible();
  },
};

/** Read once, then kept: the field clears, and the first meeting is named. */
export const Added: Story = {
  play: async ({ canvasElement, args }) => {
    const panel = within(themePanel(canvasElement));
    const field = panel.getByRole("textbox", { name: "Private calendar address" });
    await userEvent.type(field, "webcal://calendar.example.com/private-0000/basic.ics");
    await userEvent.keyboard("{Enter}");
    await expect(args.onAdd).toHaveBeenCalledWith(
      "webcal://calendar.example.com/private-0000/basic.ics",
    );
    await expect(await panel.findByRole("status")).toHaveTextContent(
      "Its first meeting: Atlas Freight: renewal check-in",
    );
    await expect(field).toHaveValue("");
    await expect(args.onSaved).toHaveBeenCalled();
  },
};

/** Refused: why, in fixed words, tied to the field, which keeps focus and the address. */
export const Refused: Story = {
  args: {
    onAdd: fn(
      async (): Promise<CalendarResult> => ({
        ok: false,
        message: "The address answered with an error (404).",
      }),
    ),
  },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const field = panel.getByRole("textbox", { name: "Private calendar address" });
    await userEvent.type(field, "https://calendar.example.com/missing.ics");
    await userEvent.click(panel.getByRole("button", { name: "Add calendar" }));
    await expect(await panel.findByRole("alert")).toHaveTextContent(
      "The address answered with an error (404).",
    );
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveFocus();
    await expect(field).toHaveValue("https://calendar.example.com/missing.ics");
  },
};

/** Nothing pasted yet: it says so, without asking the server. */
export const Blank: Story = {
  play: async ({ canvasElement, args }) => {
    const panel = within(themePanel(canvasElement));
    await userEvent.click(panel.getByRole("button", { name: "Add calendar" }));
    await expect(await panel.findByRole("alert")).toHaveTextContent(
      "Paste your calendar’s private address first.",
    );
    await expect(args.onAdd).not.toHaveBeenCalled();
  },
};
