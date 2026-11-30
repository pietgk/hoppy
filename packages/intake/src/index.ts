export {
  CanonicalIntake,
  type DedupeResult,
  dedupeIntakes,
  dedupeKeyFor,
  type IntakeLink,
  type RawIntake,
} from "./dedupe.ts";
export {
  gmailIntakeSource,
  type IntakeSource,
  IntakeSourceError,
  IntakeSources,
  IntakeSourcesLive,
  UnknownIntakeSource,
} from "./intake-source.ts";
export { IntakeServer } from "./server.ts";
