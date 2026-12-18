import { join } from "node:path";
import { Config, ConfigProvider, Context, Effect, Layer, Option, Schema } from "effect";

/** `--flag` names Hoppy takes after the program (ADR 0015). */
export const settingFlags = ["data", "tick-dir", "duty-bot", "label-in", "label-handled"] as const;
export type SettingFlag = (typeof settingFlags)[number];

/** Hoppy core takes every flag; Hoppy intake takes the ones core passes it. */
export const coreFlags: ReadonlyArray<SettingFlag> = settingFlags;
export const intakeFlags: ReadonlyArray<SettingFlag> = ["data", "label-in", "label-handled"];

export class SettingsArgumentError extends Schema.TaggedError<SettingsArgumentError>()(
  "SettingsArgumentError",
  { message: Schema.String },
) {}

/** The flags that were given, with the value as written. */
export type LaunchArguments = Readonly<Partial<Record<SettingFlag, string>>>;

/**
 * Reads `--flag value` and `--flag=value` words. An unknown flag, a repeated one or a flag
 * without a value stops startup, so a mistyped word never silently falls back to a default.
 */
export const parseSettingArguments = (
  argv: ReadonlyArray<string>,
  accepted: ReadonlyArray<SettingFlag>,
): Effect.Effect<LaunchArguments, SettingsArgumentError> =>
  Effect.gen(function* () {
    const found: Partial<Record<SettingFlag, string>> = {};
    for (let index = 0; index < argv.length; index += 1) {
      const word = argv[index] ?? "";
      const equals = word.indexOf("=");
      const name = word.startsWith("--") ? word.slice(2, equals === -1 ? undefined : equals) : "";
      const flag = accepted.find((candidate) => candidate === name);
      if (flag === undefined) {
        return yield* new SettingsArgumentError({ message: `Unknown argument ${word}` });
      }
      if (found[flag] !== undefined) {
        return yield* new SettingsArgumentError({ message: `--${flag} is given twice` });
      }
      let value: string | undefined;
      if (equals === -1) {
        index += 1;
        value = argv[index];
      } else {
        value = word.slice(equals + 1);
      }
      if (value === undefined || value === "") {
        return yield* new SettingsArgumentError({ message: `--${flag} needs a value` });
      }
      found[flag] = value;
    }
    return found;
  });

/** The words core passes the Hoppy intake child: only the ones Hoppy intake takes. */
export const intakeArguments = (args: LaunchArguments): Array<string> =>
  intakeFlags.flatMap((flag) => {
    const value = args[flag];
    return value === undefined ? [] : [`--${flag}`, value];
  });

interface Setting {
  readonly name: string;
  readonly flag: SettingFlag;
  /** The `NAME=value` word on the integration's line that an argument replaces. */
  readonly word: string;
  /** What the argument sets: `--data` names a folder, the setting is a file inside it. */
  readonly fromArgument: (value: string) => string;
  readonly fallback: string;
  readonly isLabel?: true;
}

const settings: ReadonlyArray<Setting> = [
  {
    name: "core database",
    flag: "data",
    word: "HOPPY_CORE_DB_PATH",
    fromArgument: (folder) => join(folder, "core.db"),
    fallback: ":memory:",
  },
  {
    name: "intake database",
    flag: "data",
    word: "HOPPY_INTAKE_DB_PATH",
    fromArgument: (folder) => join(folder, "intake.db"),
    fallback: ":memory:",
  },
  {
    name: "tick directory",
    flag: "tick-dir",
    word: "HOPPY_TICK_DIR",
    fromArgument: (value) => value,
    fallback: "",
  },
  {
    name: "duty bot",
    flag: "duty-bot",
    word: "HOPPY_DUTY_BOT",
    fromArgument: (value) => value,
    fallback: "",
  },
  {
    name: "label in",
    flag: "label-in",
    word: "GMAIL_LABEL_IN",
    fromArgument: (value) => value,
    fallback: "Hoppy/In",
    isLabel: true,
  },
  {
    name: "label handled",
    flag: "label-handled",
    word: "GMAIL_LABEL_HANDLED",
    fromArgument: (value) => value,
    fallback: "Hoppy/Handled",
    isLabel: true,
  },
];

/** Names of the three Gmail keys. They are secrets on the line; `get_settings` names them only. */
export const gmailKeyNames = ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN"];

/**
 * The arguments and the environment the process started with. Config reads see the arguments
 * first (see {@link launchLayer}); this keeps them apart so `get_settings` can say where each
 * value came from.
 */
export const Launch = Context.Reference<{
  readonly args: LaunchArguments;
  readonly environment: ConfigProvider.ConfigProvider;
}>("@hoppy/shared/Launch", {
  // Without the launch layer, as in a test, nothing was given as an argument.
  defaultValue: () => ({ args: {}, environment: ConfigProvider.fromEnv() }),
});

/** Config names the arguments stand in for, with the values they give. */
const argumentWords = (args: LaunchArguments): Record<string, string> =>
  Object.fromEntries(
    settings.flatMap((setting) => {
      const given = args[setting.flag];
      return given === undefined ? [] : [[setting.word, setting.fromArgument(given)]];
    }),
  );

/**
 * Provides {@link Launch} and puts the arguments ahead of the environment for every `Config`
 * read, so argument, then line word, then default holds for each setting without each reader
 * knowing about arguments. Tests that supply their own provider do not use this layer.
 */
export const launchLayer = (
  argv: ReadonlyArray<string>,
  accepted: ReadonlyArray<SettingFlag>,
): Layer.Layer<never, SettingsArgumentError> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const args = yield* parseSettingArguments(argv, accepted);
      const environment = yield* ConfigProvider.ConfigProvider;
      return Layer.merge(
        Layer.succeed(Launch)({ args, environment }),
        ConfigProvider.layerAdd(ConfigProvider.fromEnvRecord(argumentWords(args)), {
          asPrimary: true,
        }),
      );
    }),
  );

export const SettingSource = Schema.Literals(["argument", "line word", "default"]);
export type SettingSource = typeof SettingSource.Type;

export const EffectiveSetting = Schema.Struct({
  name: Schema.String,
  /** The argument that sets it. */
  flag: Schema.String,
  /** The value Hoppy runs with. Empty means unset: no tick directory, no duty bot. */
  value: Schema.String,
  source: SettingSource,
});
export type EffectiveSetting = typeof EffectiveSetting.Type;

/** The answer of `get_settings`. It holds no value of a Gmail key. */
export const SettingsAnswer = Schema.Struct({
  settings: Schema.Array(EffectiveSetting),
  /** Which of the three Gmail keys are in core's environment, by name. */
  gmailKeys: Schema.Array(Schema.Struct({ name: Schema.String, present: Schema.Boolean })),
});
export type SettingsAnswer = typeof SettingsAnswer.Type;

/** Each setting's effective value and where it came from: argument, line word or default. */
export const readSettings: Effect.Effect<SettingsAnswer> = Effect.gen(function* () {
  const { args, environment } = yield* Launch;
  const fromWord = (word: string) =>
    Config.option(Config.String(word))
      .parse(environment)
      .pipe(Effect.orElseSucceed(() => Option.none<string>()));
  const effective: Array<EffectiveSetting> = [];
  for (const setting of settings) {
    const given = args[setting.flag];
    const word = yield* fromWord(setting.word);
    const trimmed = Option.map(word, (value) => value.trim());
    const blank = (value: string) => setting.isLabel === true && value.trim() === "";
    let value = setting.fallback;
    let source: SettingSource = "default";
    if (given !== undefined && !blank(given)) {
      value = setting.fromArgument(given).trim();
      source = "argument";
    } else if (Option.isSome(trimmed) && (setting.isLabel ? trimmed.value !== "" : true)) {
      value = trimmed.value;
      source = "line word";
    }
    effective.push({ name: setting.name, flag: `--${setting.flag}`, value, source });
  }
  const gmailKeys: Array<{ name: string; present: boolean }> = [];
  for (const name of gmailKeyNames) {
    gmailKeys.push({ name, present: Option.isSome(yield* fromWord(name)) });
  }
  return { settings: effective, gmailKeys };
});
