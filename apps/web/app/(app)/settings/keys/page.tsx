import type { Metadata } from "next";
import { DeviceKeysPanel, DeviceKeysProvider } from "@/components/keys/device-keys";
import { HomeScreenHint } from "@/components/keys/home-screen-hint";
import { VaultKeysPanel } from "@/components/keys/vault-keys";
import { SettingsSection } from "@/components/settings-section";
import { requireViewer } from "@/lib/auth/viewer";
import { keyRouteDeps } from "@/lib/keys/deps";
import { vaultSnapshot } from "@/lib/keys/routes";

export const metadata: Metadata = { title: "Keys · Settings · Earshot" };

export default async function KeysSettingsPage() {
  const viewer = await requireViewer("/settings/keys");
  const vault = await vaultSnapshot(viewer, await keyRouteDeps());
  // Keys stored before the vault went off stay listed, so they can be removed.
  const showVault = vault.credentials.length > 0;

  return (
    <div className="flex flex-col gap-10">
      <header className="flex flex-col gap-2">
        <h1 className="font-serif text-4xl tracking-tight">Keys</h1>
        <p className="max-w-prose text-pretty text-muted-foreground">
          Earshot runs on your own keys: one that turns speech into text, and one for the model that
          suggests CRM changes. This browser checks each key directly with its provider. Only its
          last four characters are shown.
        </p>
      </header>

      <DeviceKeysProvider>
        <SettingsSection
          id="on-this-device"
          title="On this device"
          description={
            <>
              Keys are encrypted in this browser. It sends each key directly to its provider. They
              stay here when you sign out, and Earshot opens them only for you. On a shared
              computer, choose “Sign out and remove my keys” in the account menu. Clearing this
              site’s data deletes them. Each device needs its own.
            </>
          }
        >
          <HomeScreenHint />
          <DeviceKeysPanel />
        </SettingsSection>

        {showVault && (
          <SettingsSection
            id="vault"
            title="Legacy server keys"
            description="You can remove keys saved by an earlier version of Earshot."
          >
            <VaultKeysPanel initialCredentials={vault.credentials} />
          </SettingsSection>
        )}
      </DeviceKeysProvider>
    </div>
  );
}
