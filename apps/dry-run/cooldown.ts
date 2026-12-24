import { existsSync, readFileSync, writeFileSync } from "node:fs";

export class RateLimit extends Error {
  readonly until: number;
  constructor(seconds: string | null) {
    const delay = seconds && /^\d+$/.test(seconds) ? Number(seconds) : 0;
    const until = Date.now() + delay * 1000;
    super(
      delay
        ? "Spotify limit reached. Resume after " +
            new Date(until).toLocaleString()
        : "Spotify limit reached. Retry later.",
    );
    this.until = until;
  }
}

export function checkCooldown(path: string) {
  if (!existsSync(path)) return;
  const until = Number(readFileSync(path, "utf8"));
  if (until > Date.now())
    throw Error(
      "Spotify requested a pause until " + new Date(until).toLocaleString(),
    );
}

export function saveCooldown(path: string, error: RateLimit) {
  writeFileSync(path, String(error.until), { mode: 0o600 });
}
