import { connect, createServer } from "node:net";

const answers = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port });
    const done = (answered: boolean) => {
      socket.destroy();
      resolve(answered);
    };
    socket.setTimeout(1_000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

/**
 * Whether nothing on this computer uses `port`. Listening on every address isn't proof: macOS allows
 * it while another program holds 127.0.0.1, which then answers for localhost. So this asks both.
 */
export async function portFree(port: number): Promise<boolean> {
  if ((await answers("127.0.0.1", port)) || (await answers("::1", port))) return false;
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, () => probe.close(() => resolve(true)));
  });
}
