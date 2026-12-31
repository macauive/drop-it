import assert from "node:assert/strict";
import test from "node:test";
import { poolOptions } from "../web/pool-options.js";

test("pool dropdown sorts names, includes the current selection once and offers All pools", () => {
  const pools = ["Travel", "Ideas", "Design"];
  assert.deepEqual(poolOptions(pools, "Ideas", "").options, [
    "",
    "Design",
    "Ideas",
    "Travel",
  ]);
  assert.deepEqual(poolOptions(pools, "Reading", "").options, [
    "",
    "Design",
    "Ideas",
    "Reading",
    "Travel",
  ]);
  assert.deepEqual(poolOptions([], "", "").options, [""]);
});

test("typing an exact pool name prioritizes it over partial matches", () => {
  const pools = [
    "Product design",
    "Art",
    "Fine art",
    "Art books",
    "Abstract art",
  ];
  assert.deepEqual(poolOptions(pools, "", "  aRt ").options, [
    "Art",
    "Abstract art",
    "Art books",
    "Fine art",
  ]);
  assert.deepEqual(poolOptions(pools, "", "unknown").options, []);
});

test("exact lookup accepts valid unlisted names when pool suggestions reach the server limit", () => {
  const pools = Array.from({ length: 100 }, (_, i) => "Pool " + i);
  assert.deepEqual(poolOptions(pools, "", "  New   ideas "), {
    options: ["New ideas"],
    extra: "New ideas",
  });
  assert.equal(poolOptions(pools, "", "pool 5").extra, null);
  assert.deepEqual(poolOptions(pools, "", "<invalid>").options, []);
});
