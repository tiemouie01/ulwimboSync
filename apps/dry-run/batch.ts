import { checkCooldown } from "./cooldown";

export const batchSize = 25;

// Space calls only when another query is pending. Recheck the shared cooldown
// after waiting in case another runner received a Retry-After response.
export async function* batch<T>(
  queries: Iterable<T>,
  cooldown: string,
  limit = batchSize,
  stopped = () => false,
  wait = (ms: number) => Bun.sleep(ms),
) {
  let sent = 0;
  for (const item of queries) {
    if (sent >= limit || stopped()) return;
    if (sent) await wait(2000);
    if (stopped()) return;
    checkCooldown(cooldown);
    sent++;
    yield item;
  }
}
