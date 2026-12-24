import { StatePill, type StatePillState } from "@earshot/ui/components/state-pill";
import type { Meta, StoryObj } from "@storybook/react-vite";

// Full class names, so Tailwind's scanner finds them.
const STATES: { state: Exclude<StatePillState, "neutral">; swatch: string; meaning: string }[] = [
  {
    state: "proposed",
    swatch: "border border-state-proposed-border bg-state-proposed-bg text-state-proposed-text",
    meaning: "Heard on the call, waiting for review",
  },
  {
    state: "conflict",
    swatch: "border border-state-conflict-border bg-state-conflict-bg text-state-conflict-text",
    meaning: "The CRM changed since the call",
  },
  {
    state: "synced",
    swatch: "border border-state-synced-border bg-state-synced-bg text-state-synced-text",
    meaning: "Written to the CRM, with evidence",
  },
  {
    state: "failed",
    swatch: "border border-state-failed-border bg-state-failed-bg text-state-failed-text",
    meaning: "The write failed and can be retried",
  },
];

function ThemePanel({ theme }: { theme: "light" | "dark" }) {
  return (
    <section
      data-theme={theme}
      aria-label={`${theme} theme`}
      className="flex flex-col gap-4 rounded-xl bg-background p-6 text-foreground ring-1 ring-border"
    >
      <p className="font-medium text-sm capitalize">{theme}</p>
      <ul className="flex flex-col gap-3">
        {STATES.map(({ state, swatch, meaning }) => (
          <li key={state} className="flex items-center gap-4">
            <span
              className={`flex size-10 shrink-0 items-center justify-center rounded-lg font-medium text-sm ${swatch}`}
            >
              Aa
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <code className="font-mono text-xs">--es-state-{state}-*</code>
              <span className="text-muted-foreground text-xs">{meaning}</span>
            </span>
            <StatePill state={state} />
          </li>
        ))}
      </ul>
    </section>
  );
}

const meta = {
  title: "Foundations/State colors",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Earshot reserves color for meaning: amber conflict, green synced, violet failed. What is only
 * proposed has no color yet, and red is the cord's alone. Each solid is at least 3:1 and each text
 * at least 4.5:1 on every surface.
 * Both themes render side by side (data-theme works on any element), so the page theme is
 * pinned to light.
 */
export const StateColors: Story = {
  name: "State colors",
  globals: { theme: "light" },
  render: () => (
    <div className="grid max-w-4xl gap-6 md:grid-cols-2">
      <ThemePanel theme="light" />
      <ThemePanel theme="dark" />
    </div>
  ),
};
