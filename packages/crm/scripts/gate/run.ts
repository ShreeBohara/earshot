const args = process.argv.slice(2);
const [mode, provider] = args;
if (mode === "--dry" && args.length === 1) {
  try {
    const { runDryGate } = await import("./dry.ts");
    process.stdout.write(`${JSON.stringify(await runDryGate())}\n`);
  } catch {
    process.stderr.write('{"version":1,"mode":"dry","result":"failed"}\n');
    process.exitCode = 1;
  }
} else if (
  mode === "--live" &&
  args.length === 2 &&
  (provider === "hubspot" || provider === "attio")
) {
  try {
    const { readLiveSettings, runLiveGate } = await import("./live.ts");
    const report = await runLiveGate(provider, readLiveSettings(provider, process.env), fetch);
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (report.result !== "passed") process.exitCode = 1;
  } catch {
    process.stderr.write('{"version":1,"mode":"live","result":"failed","phase":"configuration"}\n');
    process.exitCode = 1;
  }
} else {
  process.stderr.write(
    "Usage: pnpm --filter @earshot/crm crm:gate --dry | --live <hubspot|attio>\n",
  );
  process.exitCode = 1;
}
