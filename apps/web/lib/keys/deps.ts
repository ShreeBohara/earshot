import "server-only";
import { log } from "../auth";
import { getDb } from "../db";
import type { KeyRouteDeps } from "./routes";
export async function keyRouteDeps(): Promise<KeyRouteDeps> {
  return { db: await getDb(), log };
}
