import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { MEETINGS } from "./fixtures";
import { MeetingList } from "./meeting-list";

const meta = {
  title: "Web/Calendar/MeetingList",
  component: MeetingList,
  decorators: [
    (Story) => (
      <div className="max-w-2xl">
        <Story />
      </div>
    ),
    bothThemes,
  ],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { meetings: MEETINGS },
} satisfies Meta<typeof MeetingList>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The next meetings, soonest first: each one's account and who links it, by a contact's email or
 * by a company's domain; another company on the invitation, "also with"; and an internal meeting
 * that matches no account.
 */
export const Meetings: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    const list = panel.getByRole("list", { name: "Next meetings" });
    const rows = within(list).getAllByRole("listitem");
    await expect(rows).toHaveLength(MEETINGS.length);
    const [renewal, pilot, questionnaire, internal] = rows as HTMLElement[];
    await expect(
      within(renewal as HTMLElement).getByRole("link", { name: "Atlas Freight" }),
    ).toHaveAttribute("href", `/accounts/${MEETINGS[0]?.account?.id}`);
    await expect(renewal).toHaveTextContent("Signe Lindqvist, by a contact’s email");
    await expect(pilot).toHaveTextContent("Greta Costa and Yara Yilmaz, by a contact’s email");
    await expect(pilot).toHaveTextContent("Also with Atlas Freight");
    await expect(questionnaire).toHaveTextContent(
      "procurement@globelex-systems.example, by email domain",
    );
    await expect(internal).toHaveTextContent("No account matched");
  },
};

/** No meetings in the next two weeks. */
export const Empty: Story = {
  args: { meetings: [] },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByText("No meetings in the next two weeks.")).toBeVisible();
  },
};
