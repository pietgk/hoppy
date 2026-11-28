import type { IntakeSourceType } from "@hoppy/shared";
import { IntakeSourceType as IntakeSourceTypeSchema } from "@hoppy/shared";
import { Schema } from "effect";

/** A raw item a source just fetched. Dedupe has not run yet. */
export interface RawIntake {
  readonly sourceType: IntakeSourceType;
  readonly externalId: string;
}

/** One unique intake after dedupe. The first raw item for a key wins. */
export const CanonicalIntake = Schema.Struct({
  dedupeKey: Schema.String,
  sourceType: IntakeSourceTypeSchema,
  externalId: Schema.String,
});
export type CanonicalIntake = typeof CanonicalIntake.Type;

export interface IntakeLink {
  readonly sourceType: IntakeSourceType;
  readonly externalId: string;
  readonly dedupeKey: string;
}

export interface DedupeResult {
  readonly canonical: ReadonlyArray<CanonicalIntake>;
  readonly links: ReadonlyArray<IntakeLink>;
}

const separator = "\u001f";

/** Canonical id for an external item. The source type is part of the key. */
export const dedupeKeyFor = (sourceType: IntakeSourceType, externalId: string): string =>
  `${sourceType}${separator}${externalId}`;

/**
 * Removes duplicates. The first item for a key becomes the canonical intake.
 * Later items with the same key only add a link.
 */
export const dedupeIntakes = (items: ReadonlyArray<RawIntake>): DedupeResult => {
  const canonical: Array<CanonicalIntake> = [];
  const seen = new Map<string, CanonicalIntake>();
  const links: Array<IntakeLink> = [];
  for (const item of items) {
    const dedupeKey = dedupeKeyFor(item.sourceType, item.externalId);
    let existing = seen.get(dedupeKey);
    if (existing === undefined) {
      existing = {
        dedupeKey,
        sourceType: item.sourceType,
        externalId: item.externalId,
      };
      seen.set(dedupeKey, existing);
      canonical.push(existing);
    }
    links.push({
      sourceType: item.sourceType,
      externalId: item.externalId,
      dedupeKey,
    });
  }
  return { canonical, links };
};
