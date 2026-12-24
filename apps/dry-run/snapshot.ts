import { createHash } from "node:crypto";
import type { Track } from "./match";

export function snapshotName(
  clientId: string,
  tracks: Track[],
  recheck = false,
) {
  const digest = createHash("sha256")
    .update(JSON.stringify([clientId, tracks]))
    .digest("hex")
    .slice(0, 24);
  return digest + (recheck ? ".recheck.jsonl" : ".jsonl");
}
