import { bothThemes, bothThemesParameters, themePanel } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, within } from "storybook/test";
import {
  FakeEdgeNotice,
  MicrophoneNotice,
  ModelWaitNotice,
  NoKeyNotice,
  OfflineNotice,
  ProviderNotice,
  StartProblemNotice,
  VoiceNotice,
} from "./capture-notice";

// The capture screen's empty and error states, one story each.
const meta = {
  title: "Web/Capture/CaptureNotice",
  component: NoKeyNotice,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { missing: "both" },
} satisfies Meta<typeof NoKeyNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No key on this device: what a debrief needs, where to get each key, and Settings → Keys. */
export const NoKey: Story = {
  play: async ({ canvasElement }) => {
    const link = within(themePanel(canvasElement)).getByRole("link", {
      name: "Open Settings → Keys",
    });
    await expect(link).toHaveAttribute("href", "/settings/keys");
    await expect(
      within(themePanel(canvasElement)).getByRole("link", { name: /Get a key from Deepgram/ }),
    ).toHaveAttribute("href", "https://console.deepgram.com/");
  },
};

/** The speech key is here; one model key is missing. */
export const NoModelKey: Story = {
  args: { missing: "llm" },
  play: async ({ canvasElement }) => {
    const panel = within(themePanel(canvasElement));
    await expect(panel.getByText("Add one more key to start")).toBeVisible();
    await expect(panel.queryByRole("link", { name: /Deepgram/ })).toBeNull();
  },
};

/** A free plan's limit, mid-debrief: nothing is lost, and the rep can keep talking. */
export const ModelRateLimited: Story = {
  render: () => <ModelWaitNotice wait={{ provider: "groq", seconds: 38 }} ending={false} />,
  play: async ({ canvasElement }) => {
    await expect(within(themePanel(canvasElement)).getByRole("alert")).toHaveTextContent(
      "Groq is limiting requests",
    );
  },
};

export const ModelRateLimitedWhileEnding: Story = {
  render: () => <ModelWaitNotice wait={{ provider: "groq", seconds: 38 }} ending />,
};

export const MicrophoneDenied: Story = {
  render: () => <MicrophoneNotice code="permission_denied" onRetry={fn()} />,
  play: async ({ canvasElement }) => {
    const alert = within(themePanel(canvasElement)).getByRole("alert");
    await expect(alert).toHaveTextContent("The microphone is blocked");
  },
};

/** WebKit bug 319706: the mic fails while permission reads as granted. */
export const SafariMicrophoneStuck: Story = {
  render: () => <MicrophoneNotice code="permission_stuck" onRetry={fn()} />,
  play: async ({ canvasElement }) => {
    await expect(within(themePanel(canvasElement)).getByRole("alert")).toHaveTextContent(
      "quit Safari completely, reopen it",
    );
  },
};

export const NoMicrophone: Story = {
  render: () => <MicrophoneNotice code="device_unavailable" />,
};

export const ProviderRejectedKey: Story = {
  render: () => <ProviderNotice code="provider_rejected" />,
};

export const ProviderUnavailable: Story = {
  render: () => <ProviderNotice code="provider_unavailable" onRetry={fn()} />,
};

export const RateLimited: Story = { render: () => <VoiceNotice code="rate_limited" /> };

export const OfflineDuringSession: Story = { render: () => <OfflineNotice live /> };

export const OfflineBeforeStart: Story = { render: () => <OfflineNotice live={false} /> };

export const SessionRefused: Story = {
  render: () => (
    <StartProblemNotice
      problem={{ kind: "session", error: "too_many_requests", retryAfterSeconds: 300 }}
    />
  ),
};

export const KeysUnavailable: Story = {
  render: () => <StartProblemNotice problem={{ kind: "keys_unavailable" }} />,
};

/** Development only: fake mode, with no e2e edge Worker listening. */
export const FakeModeWithoutEdge: Story = {
  render: () => <FakeEdgeNotice scenarioUrl="http://localhost:8787/v1/e2e/scenario" />,
};
