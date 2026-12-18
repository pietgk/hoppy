import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Config, ConfigProvider, Effect } from "effect";
import {
  coreFlags,
  intakeArguments,
  intakeFlags,
  launchLayer,
  parseSettingArguments,
  readSettings,
} from "./settings.ts";

// Intent (the user's ask, HOPP-39 part 1): per setting an argument wins over a line word, and a
// line word wins over the default, for the value the program really reads and for what
// get_settings reports.

const run = <A, E>(
  effect: Effect.Effect<A, E>,
  argv: ReadonlyArray<string>,
  environment: Record<string, string>,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(launchLayer(argv, coreFlags)),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment))),
    ) as Effect.Effect<A, never>,
  );

const cases = [
  {
    name: "core database",
    flag: "data",
    argument: "/data/hoppy",
    expectedFromArgument: "/data/hoppy/core.db",
    word: "HOPPY_CORE_DB_PATH",
    wordValue: "/old/core.db",
    fallback: ":memory:",
  },
  {
    name: "intake database",
    flag: "data",
    argument: "/data/hoppy",
    expectedFromArgument: "/data/hoppy/intake.db",
    word: "HOPPY_INTAKE_DB_PATH",
    wordValue: "/old/intake.db",
    fallback: ":memory:",
  },
  {
    name: "tick directory",
    flag: "tick-dir",
    argument: "/run/hoppy",
    expectedFromArgument: "/run/hoppy",
    word: "HOPPY_TICK_DIR",
    wordValue: "/old/tick",
    fallback: "",
  },
  {
    name: "duty bot",
    flag: "duty-bot",
    argument: "/bin/bot",
    expectedFromArgument: "/bin/bot",
    word: "HOPPY_DUTY_BOT",
    wordValue: "/old/bot",
    fallback: "",
  },
  {
    name: "label in",
    flag: "label-in",
    argument: "Jobs/In",
    expectedFromArgument: "Jobs/In",
    word: "GMAIL_LABEL_IN",
    wordValue: "Old/In",
    fallback: "Hoppy/In",
  },
  {
    name: "label handled",
    flag: "label-handled",
    argument: "Jobs/Done",
    expectedFromArgument: "Jobs/Done",
    word: "GMAIL_LABEL_HANDLED",
    wordValue: "Old/Done",
    fallback: "Hoppy/Handled",
  },
];

for (const c of cases) {
  const reported = (argv: Array<string>, environment: Record<string, string>) =>
    run(
      readSettings.pipe(Effect.map((answer) => answer.settings.find((s) => s.name === c.name))),
      argv,
      environment,
    );
  const read = (argv: Array<string>, environment: Record<string, string>) =>
    run(
      Effect.gen(function* () {
        return yield* Config.String(c.word).pipe(Config.withDefault(c.fallback));
      }),
      argv,
      environment,
    );

  it.live(`${c.name}: an argument wins over a line word`, () =>
    Effect.promise(async () => {
      const argv = [`--${c.flag}`, c.argument];
      const environment = { [c.word]: c.wordValue };
      assert.equal(await read(argv, environment), c.expectedFromArgument);
      assert.deepStrictEqual(await reported(argv, environment), {
        name: c.name,
        flag: `--${c.flag}`,
        value: c.expectedFromArgument,
        source: "argument",
      });
    }),
  );

  it.live(`${c.name}: a line word wins over the default`, () =>
    Effect.promise(async () => {
      const environment = { [c.word]: c.wordValue };
      assert.equal(await read([], environment), c.wordValue);
      assert.deepStrictEqual(await reported([], environment), {
        name: c.name,
        flag: `--${c.flag}`,
        value: c.wordValue,
        source: "line word",
      });
    }),
  );

  it.live(`${c.name}: with neither, the default holds`, () =>
    Effect.promise(async () => {
      assert.equal(await read([], {}), c.fallback);
      assert.deepStrictEqual(await reported([], {}), {
        name: c.name,
        flag: `--${c.flag}`,
        value: c.fallback,
        source: "default",
      });
    }),
  );
}

it.live("get_settings names the Gmail keys and never holds their values", () =>
  Effect.promise(async () => {
    const answer = await run(readSettings, [], {
      GMAIL_CLIENT_ID: "sentinel-client-id",
      GMAIL_CLIENT_SECRET: "sentinel-client-secret",
    });
    assert.deepStrictEqual(answer.gmailKeys, [
      { name: "GMAIL_CLIENT_ID", present: true },
      { name: "GMAIL_CLIENT_SECRET", present: true },
      { name: "GMAIL_REFRESH_TOKEN", present: false },
    ]);
    assert.doesNotMatch(JSON.stringify(answer), /sentinel/);
  }),
);

it.live("a mistyped argument stops startup instead of falling back to a default", () =>
  Effect.promise(async () => {
    const failure = async (argv: Array<string>) =>
      Effect.runPromise(
        parseSettingArguments(argv, coreFlags).pipe(
          Effect.match({ onFailure: (error) => error.message, onSuccess: () => "accepted" }),
        ),
      );
    assert.equal(await failure(["--tick-dri", "/x"]), "Unknown argument --tick-dri");
    assert.equal(await failure(["--data"]), "--data needs a value");
    assert.equal(await failure(["--data", "/a", "--data=/b"]), "--data is given twice");
    assert.equal(await failure(["--duty-bot=/bin/bot"]), "accepted");
    // Hoppy intake does not take the tick directory.
    const intake = await Effect.runPromise(
      parseSettingArguments(["--tick-dir", "/x"], intakeFlags).pipe(
        Effect.match({ onFailure: (error) => error.message, onSuccess: () => "accepted" }),
      ),
    );
    assert.equal(intake, "Unknown argument --tick-dir");
  }),
);

it("core passes intake only the arguments intake takes", () => {
  assert.deepStrictEqual(
    intakeArguments({ data: "/d", "tick-dir": "/t", "duty-bot": "/b", "label-in": "A" }),
    ["--data", "/d", "--label-in", "A"],
  );
});
