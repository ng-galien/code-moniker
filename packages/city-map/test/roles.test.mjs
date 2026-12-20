import test from "node:test";
import assert from "node:assert/strict";
import { representationProfile, representationLabel } from "../dist/roles.js";
import { buildingStyle } from "../dist/building-style.js";
const profile = (...kinds) =>
  representationProfile(
    kinds.map((kind, i) => ({ id: String(i), label: "police-test-api", kind })),
  );

test("test-only evidence selects the civic courtyard, mixed code keeps its owner and an annex", () => {
  const civic = profile("module", "test", "param", "local");
  assert.equal(civic.family, "tests");
  assert.equal(buildingStyle("a", civic).variant, 4);
  const mixed = profile("test", "fn", "struct");
  assert.equal(mixed.family, "code");
  assert.equal(buildingStyle("a", mixed).civicAnnex, true);
  assert.match(representationLabel(mixed), /annexe de tests/);
  assert.deepEqual(mixed.evidence, [
    "1 kind test",
    "1 kind exécutable hors test",
    "1 kind type concret",
  ]);
});
test("roles do not infer tests or exported APIs from names or aliases", () => {
  assert.equal(profile("type", "key").family, "unknown");
  assert.equal(buildingStyle("tests/police.ts", profile("fn")).civic, false);
  assert.equal(profile("interface").family, "contracts");
  assert.equal(profile("table", "column").family, "data");
  assert.equal(profile("section", "comment").family, "docs");
  assert.equal(profile("interface", "table").family, "unknown");
});
