import { siteMark } from "../web/site-marks.js";
import { dropSummary } from "../web/drop-summary.js";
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

test("quick assignment offers existing pools and validated new names without All pools", () => {
  assert.deepEqual(poolOptions(["Travel"], "Travel", "", "move").options, [
    "Travel",
  ]);
  assert.equal(
    poolOptions(["Travel"], "Travel", " New   ideas ", "move").extra,
    "New ideas",
  );
  assert.equal(
    poolOptions(["Travel"], "Travel", "<invalid>", "move").extra,
    null,
  );
  assert.equal(poolOptions(["Travel"], "Travel", "travel", "move").extra, null);
  assert.equal(poolOptions([], "", "web_dev", "tag").extra, "web_dev");
});
test("drop previews remove repeated headings without dropping distinct text", () => {
  const item = {
    title: "Reading list",
    summary: "Reading list",
    notes: "",
    sourceUrl: "https://example.org",
  };
  assert.equal(dropSummary(item), "");
  assert.equal(
    dropSummary({ ...item, summary: "READING   LIST — Keep this text." }),
    "Keep this text.",
  );
  assert.equal(
    dropSummary({ ...item, summary: "Reading lists by year" }),
    "Reading lists by year",
  );
  assert.equal(
    dropSummary({ ...item, notes: "Notes instead" }),
    "Notes instead",
  );
  assert.equal(dropSummary({ ...item, excerpt: item.sourceUrl }), "");
  assert.equal(
    dropSummary({ ...item, summary: "Reading list for next month" }),
    "Reading list for next month",
  );
  assert.equal(
    dropSummary({ ...item, summary: "Reading list\nFirst book" }),
    "First book",
  );
});
test("local site icons match domain boundaries and use initials for unknown sites", () => {
  assert.ok(siteMark("docs.github.com").path);
  assert.equal(siteMark("notgithub.com").path, null);
  assert.equal(siteMark("github.com.example.org").path, null);
  assert.equal(siteMark("www.example.org").letter, "E");
});
