// The ports Playwright's own dev servers use. Set EARSHOT_WEB_PORT and EARSHOT_EDGE_PORT to run two
// checkouts at once: a server that's already on a port is reused outside CI, whichever checkout
// started it.
function port(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`${name} must be a port number, not "${raw}"`);
  }
  return value;
}

export const LOCAL_PORT = port("EARSHOT_WEB_PORT", 3100);
export const LOCAL_ORIGIN = `http://localhost:${LOCAL_PORT}`;
export const EDGE_PORT = port("EARSHOT_EDGE_PORT", 8787);
