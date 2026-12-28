import { expect, test } from "bun:test";
import { batch } from "./batch";
import { carryForward } from "./snapshot";

test("default batch stops after 25 searches with no extra wait", async () => {
  const pauses: number[] = [];
  const calls: number[] = [];
  for await (const n of batch(
    Array.from({ length: 50 }, (_, i) => i),
    "unused.test",
    undefined,
    undefined,
    async (ms) => {
      pauses.push(ms);
    },
  ))
    calls.push(n);
  expect(calls).toHaveLength(25);
  expect(pauses).toEqual(Array(24).fill(2000));
});
test("pause interrupts the gap before another request", async () => {
  let stopped = false;
  const sent = [];
  for await (const n of batch(
    [1, 2],
    "unused.test",
    2,
    () => stopped,
    async () => {
      stopped = true;
    },
  ))
    sent.push(n);
  expect(sent).toEqual([1]);
});
test("snapshot reuse skips removed, changed and repeated tracks", () => {
  const track = {
    id: "a",
    title: "Example",
    artist: "One",
    album: "Sky",
    seconds: 123,
  };
  const result = { track, status: "likely", candidates: ["saved"] };
  const rows = carryForward(
    [track, { ...track, id: "b", seconds: 120 }],
    [
      {
        key: "prior",
        results: [
          result,
          { ...result, track: { ...track, id: "b" } },
          { ...result, track: { ...track, id: "c" } },
        ],
      },
      { key: "duplicate", results: [result] },
    ],
  );
  expect(rows).toEqual([{ key: "prior", results: [result] }]);
});
