import test from "node:test";
import assert from "node:assert/strict";
import * as cif from "../src/plugins/character-cif/evolution.ts";

test("CIF profiles preserve service versions and distinguish perception from activation", () => {
  const cases = [
    [cif.evolvingCif, 2, 1],
    [cif.identityCif, 3, 2],
    [cif.batchIdentityCif, 4, 3],
    [cif.boundedIdentityCif, 5, 3],
    [cif.eventIdentityCif, 6, 4],
    [cif.activationEventCif, 7, 4],
    [cif.perceivedEventCif, 7, 4],
  ] as const;
  for (const [profile, major, check] of cases) {
    assert.equal(profile.id, "character-cif");
    assert.equal(profile.version, major + ".0.0");
    assert.deepEqual(profile.provides, [
      "world.context-source.cognition.v1",
      ...(profile === cif.perceivedEventCif ? ["world.perception.v1"] : []),
      ...(major === 7 ? ["world.cif-activation.v1"] : []),
      "world.cognition-check.v" + check,
    ]);
  }
});
