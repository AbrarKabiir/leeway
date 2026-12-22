import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Clock, isClock, isDoc, merge, missingFrom, type Doc } from "../src/core/doc.ts";

const clocks = ["a", "b", "c"].map((n, i) => new Clock(`node${n}`, () => 1000 + i));
const pool = Array.from({ length: 12 }, (_, i) => clocks[i % 3]!.next());
const arbDoc = fc
  .dictionary(fc.constantFrom("title", "done", "tag", "gone"), fc.tuple(fc.constantFrom("x", "y", 1, true, null), fc.constantFrom(...pool)), { minKeys: 1 })
  .map((d): Doc => ({
    id: "t1", kind: "task",
    f: Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v[0]])),
    c: Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v[1]])),
  }));
const norm = (d: Doc) => JSON.stringify([Object.entries(d.f).sort(), Object.entries(d.c).sort()]);

describe("merge", () => {
  it("is commutative, associative and idempotent", async () => {
    await fc.assert(
      fc.property(arbDoc, arbDoc, arbDoc, (a, b, c) => {
        expect(norm(merge(a, b))).toBe(norm(merge(b, a)));
        expect(norm(merge(merge(a, b), c))).toBe(norm(merge(a, merge(b, c))));
        expect(merge(a, a)).toBe(a);
        const ab = merge(a, b);
        expect(merge(ab, b)).toBe(ab);
      }),
      { numRuns: 3000 },
    );
  });
  it("missingFrom is exactly what the other side needs", async () => {
    await fc.assert(
      fc.property(arbDoc, arbDoc, (a, b) => {
        const patch = missingFrom(a, b);
        const full = norm(merge(a, b));
        expect(norm(patch ? merge(b, patch) : b)).toBe(full);
        expect(missingFrom(a, merge(a, b))).toBeNull();
      }),
      { numRuns: 3000 },
    );
  });
  it("lets edits to different fields both survive", () => {
    const [x, y] = [new Clock("aaaa"), new Clock("bbbb")];
    const base: Doc = { id: "t", kind: "task", f: { title: "a", tag: "p" }, c: { title: x.next(), tag: x.next() } };
    const one: Doc = { ...base, f: { title: "renamed" }, c: { title: x.next() } };
    y.see(base.c.tag!);
    const two: Doc = { ...base, f: { tag: "q" }, c: { tag: y.next() } };
    expect(merge(merge(base, one), two).f).toEqual({ title: "renamed", tag: "q" });
  });
});

describe("clock", () => {
  it("always moves forward, even if the real clock does not", () => {
    let t = 5000;
    const c = new Clock("node", () => t);
    const a = c.next();
    t = 1000;
    const b = c.next();
    expect(b > a).toBe(true);
    expect(isClock(b)).toBe(true);
  });
  it("orders an edit after anything it has seen", () => {
    const slow = new Clock("slow", () => 1000);
    const fast = new Clock("fast", () => 9_999_999);
    const theirs = fast.next();
    slow.see(theirs);
    expect(slow.next() > theirs).toBe(true);
  });
});

it("rejects malformed documents", () => {
  const c = new Clock("node").next();
  expect(isDoc({ id: "a", kind: "task", f: { title: "x" }, c: { title: c } })).toBe(true);
  for (const bad of [
    null, [], {}, { id: "a", kind: "nope", f: { a: 1 }, c: { a: c } }, { id: "../x", kind: "task", f: { a: 1 }, c: { a: c } },
    { id: "a", kind: "task", f: { a: 1 }, c: { b: c } }, { id: "a", kind: "task", f: { a: 1 }, c: { a: "9" } },
    { id: "a", kind: "task", f: { a: 1, b: 2 }, c: { a: c } }, { id: "a", kind: "task", f: {}, c: {} },
    { id: "a", kind: "task", f: { ["__proto__x"]: 1 }, c: { ["__proto__x"]: c } },
  ])
    expect(isDoc(bad), JSON.stringify(bad)).toBe(false);
});
