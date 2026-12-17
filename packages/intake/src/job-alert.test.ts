import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import {
  fromAddress,
  jobAlertFloor,
  jobAlertQuery,
  matchesJobAlertSender,
  parseJobAlertSenders,
} from "./job-alert.ts";

// Intent: the sender list is one setting (HOPPY_JOB_ALERT_FROM) and mail matches it by sender.

it.effect(
  "the sender setting is a list of addresses and domains, lowercased, without operators",
  () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        parseJobAlertSenders("Alerts@Example.com, @example.org  example.net;alerts@example.com"),
        ["alerts@example.com", "example.org", "example.net"],
      );
      // A quote, bracket or colon would add Gmail search operators to the query.
      assert.deepStrictEqual(parseJobAlertSenders('a@example.com) OR "x" label:inbox'), []);
      assert.deepStrictEqual(parseJobAlertSenders("   "), []);
    }),
);

it.effect(
  "a From header matches a listed address exactly and a listed domain with subdomains",
  () =>
    Effect.sync(() => {
      const senders = parseJobAlertSenders("alerts@example.com example.org");
      assert.equal(fromAddress("Example Alerts <Alerts@Example.com>"), "alerts@example.com");
      assert.equal(matchesJobAlertSender("Example Alerts <alerts@example.com>", senders), true);
      assert.equal(matchesJobAlertSender("jobs@mail.example.org", senders), true);
      assert.equal(matchesJobAlertSender("jobs@example.org", senders), true);
      // Only the listed address, not the rest of its domain or a longer address.
      assert.equal(matchesJobAlertSender("other@example.com", senders), false);
      assert.equal(matchesJobAlertSender("alerts@example.com.example.net", senders), false);
      assert.equal(matchesJobAlertSender("jobs@notexample.org", senders), false);
      assert.equal(matchesJobAlertSender("not an address", senders), false);
      // The sender is the address outside the quoted name, not one written inside it.
      assert.equal(fromAddress('"<alerts@example.com>" <other@example.net>'), "other@example.net");
      assert.equal(
        matchesJobAlertSender('"<alerts@example.com>" <other@example.net>', senders),
        false,
      );
      assert.equal(
        matchesJobAlertSender(
          '"Jobs, Example" (<other@example.net>) <alerts@example.com>',
          senders,
        ),
        true,
      );
      // Two mailboxes or two bracket pairs are ambiguous, so neither counts as a listed sender.
      assert.equal(matchesJobAlertSender("alerts@example.com, other@example.net", senders), false);
      assert.equal(
        matchesJobAlertSender("<alerts@example.com> <other@example.net>", senders),
        false,
      );
      assert.equal(matchesJobAlertSender('"unclosed <alerts@example.com>', senders), false);
      // Text after the bracketed address, or an unclosed bracket after it, is not a clean mailbox.
      assert.equal(
        matchesJobAlertSender("<alerts@example.com> <other@example.net", senders),
        false,
      );
      assert.equal(matchesJobAlertSender("<alerts@example.com> other@example.net", senders), false);
      assert.equal(matchesJobAlertSender("Name <alerts@example.com", senders), false);
      assert.equal(matchesJobAlertSender("alerts@example.com", []), false);
    }),
);

it.effect("the search asks for the senders since a floor of whole days back", () =>
  Effect.sync(() => {
    assert.equal(
      jobAlertQuery(["alerts@example.com", "example.org"], "2024/01/07"),
      "from:(alerts@example.com OR example.org) after:2024/01/07",
    );
    assert.equal(jobAlertFloor(new Date(Date.UTC(2024, 0, 10, 12)), 3), "2024/01/07");
    assert.equal(jobAlertFloor(new Date(Date.UTC(2024, 2, 1, 0)), 1), "2024/02/29");
  }),
);
