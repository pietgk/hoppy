import { it } from "@effect/vitest";
import { dedupeIntakes, dedupeKeyFor, type RawIntake } from "@hoppy/intake/dedupe";
import { IntakeSourceType } from "@hoppy/shared";
import { Schema } from "effect";

const SampleId = Schema.Literals(["m1", "m2", "m3", "m4"]);

const Raw = Schema.Struct({
  sourceType: IntakeSourceType,
  externalId: SampleId,
});

const keysOf = (items: ReadonlyArray<RawIntake>): ReadonlyArray<string> =>
  [...new Set(items.map((item) => dedupeKeyFor(item.sourceType, item.externalId)))].sort();

it.prop(
  "canonical rows are the unique dedupe keys and every raw item is linked",
  { items: Schema.Array(Raw) },
  ({ items }) => {
    const result = dedupeIntakes(items);
    const unique = new Set(items.map((item) => dedupeKeyFor(item.sourceType, item.externalId)));
    return result.canonical.length === unique.size && result.links.length === items.length;
  },
);

it.prop(
  "the first raw item for a key becomes the canonical row",
  { items: Schema.Array(Raw) },
  ({ items }) => {
    const result = dedupeIntakes(items);
    return result.canonical.every((row) => {
      const first = items.find(
        (item) => dedupeKeyFor(item.sourceType, item.externalId) === row.dedupeKey,
      );
      return (
        first !== undefined &&
        first.externalId === row.externalId &&
        first.sourceType === row.sourceType
      );
    });
  },
);

it.prop("dedupe keys do not depend on input order", { items: Schema.Array(Raw) }, ({ items }) => {
  const forward = keysOf(dedupeIntakes(items).canonical);
  const backward = keysOf(dedupeIntakes([...items].reverse()).canonical);
  return forward.join("|") === backward.join("|");
});

it.prop("dedupe is idempotent on canonical rows", { items: Schema.Array(Raw) }, ({ items }) => {
  const once = dedupeIntakes(items);
  const twice = dedupeIntakes(
    once.canonical.map((row) => ({
      sourceType: row.sourceType,
      externalId: row.externalId,
    })),
  );
  return keysOf(once.canonical).join("|") === keysOf(twice.canonical).join("|");
});

it.prop(
  "the same external id from two sources stays two intakes",
  { externalId: SampleId },
  ({ externalId }) => {
    const result = dedupeIntakes([
      { sourceType: "gmail", externalId },
      { sourceType: "tabby", externalId },
    ]);
    return result.canonical.length === 2 && result.links.length === 2;
  },
);

it.prop("every link points at the key of its raw item", { items: Schema.Array(Raw) }, ({ items }) =>
  dedupeIntakes(items).links.every(
    (link) => link.dedupeKey === dedupeKeyFor(link.sourceType, link.externalId),
  ),
);
