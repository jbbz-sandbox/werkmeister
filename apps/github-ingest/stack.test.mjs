// SW-583: the synthesized template. Retention, redrive, the poller's exact rights, no SNS, no access key.
// Synthesizes offline: no AWS credentials needed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { IngestStack } from "./src/stack.mjs";

const template = Template.fromStack(new IngestStack(new App(), "Test"));
const FOURTEEN_DAYS = 1209600;

test("queue: 14-day retention, 120 s visibility, DLQ after 5 receives; DLQ keeps 14 days", () => {
  template.resourceCountIs("AWS::SQS::Queue", 2);
  template.hasResourceProperties("AWS::SQS::Queue", {
    MessageRetentionPeriod: FOURTEEN_DAYS,
    VisibilityTimeout: 120,
    RedrivePolicy: { deadLetterTargetArn: Match.anyValue(), maxReceiveCount: 5 },
  });
  template.hasResourceProperties("AWS::SQS::Queue", {
    MessageRetentionPeriod: FOURTEEN_DAYS,
    RedrivePolicy: Match.absent(),
  });
});

test("the poller user may only receive and delete on the one queue; the stack makes no access key", () => {
  const policies = Object.values(template.findResources("AWS::IAM::Policy")).filter((p) =>
    JSON.stringify(p.Properties.Users ?? []).includes("Poller"),
  );
  assert.equal(policies.length, 1);
  const statements = policies[0].Properties.PolicyDocument.Statement;
  assert.equal(statements.length, 1);
  assert.deepEqual(statements[0].Action, ["sqs:ReceiveMessage", "sqs:DeleteMessage"]);
  assert.equal(statements[0].Effect, "Allow");
  assert.deepEqual(statements[0].Resource, { "Fn::GetAtt": [queueId(false), "Arn"] });
  template.resourceCountIs("AWS::IAM::AccessKey", 0);
});

test("no SNS: the Lambda sends straight to SQS", () => {
  template.resourceCountIs("AWS::SNS::Topic", 0);
});

test("public function URL; the Lambda gets the secret parameter and the queue URL", () => {
  template.hasResourceProperties("AWS::Lambda::Url", { AuthType: "NONE" });
  template.hasResourceProperties("AWS::Lambda::Function", {
    Runtime: "nodejs22.x",
    Handler: "handler.handler",
    Environment: {
      Variables: { WEBHOOK_SECRET: { Ref: "WebhookSecret" }, QUEUE_URL: { Ref: queueId(false) } },
    },
  });
  template.hasParameter("WebhookSecret", { NoEcho: true, MinLength: 20 });
});

/** The logical id of the main queue (dlq=false) or the DLQ. */
function queueId(dlq) {
  const [id] = Object.entries(template.findResources("AWS::SQS::Queue")).find(
    ([, r]) => !r.Properties.RedrivePolicy === dlq,
  );
  return id;
}

// Multi-user path: docs/superpowers/specs/2026-12-02-github-ingest-auth-design.md.

test("Subscriptions: provisioned 1/1 (free tier), repo + user_id keys, TTL, byUser index", () => {
  template.resourceCountIs("AWS::DynamoDB::Table", 1);
  template.hasResourceProperties("AWS::DynamoDB::Table", {
    BillingMode: Match.absent(),
    ProvisionedThroughput: { ReadCapacityUnits: 1, WriteCapacityUnits: 1 },
    KeySchema: [
      { AttributeName: "repo", KeyType: "HASH" },
      { AttributeName: "user_id", KeyType: "RANGE" },
    ],
    TimeToLiveSpecification: { AttributeName: "expires_at", Enabled: true },
    GlobalSecondaryIndexes: [
      Match.objectLike({
        IndexName: "byUser",
        KeySchema: [
          { AttributeName: "user_id", KeyType: "HASH" },
          { AttributeName: "repo", KeyType: "RANGE" },
        ],
        ProvisionedThroughput: { ReadCapacityUnits: 1, WriteCapacityUnits: 1 },
      }),
    ],
  });
});

test("AllowedOwners: required, so a deploy that forgets it fails; AllowedUserIds is gone (SW-1454)", () => {
  template.hasParameter("AllowedOwners", { Type: "String", Default: Match.absent() });
  const { AllowedOwners, AllowedUserIds } = template.toJSON().Parameters;
  assert.equal(AllowedUserIds, undefined);
  const pattern = new RegExp(AllowedOwners.AllowedPattern);
  for (const ok of ["jbbz-sandbox", "a,b-c"]) assert.ok(pattern.test(ok), ok);
  for (const bad of ["", "a,", ",a", "a, b", "a/b"]) assert.ok(!pattern.test(bad), bad);
});

test("user poller role: only the broker may assume it, only with the gh_user_id tag, for 1 h", () => {
  const role = userPollerRole();
  assert.equal(role.Properties.MaxSessionDuration, 3600);
  const [trust] = role.Properties.AssumeRolePolicyDocument.Statement;
  assert.deepEqual(trust.Action, ["sts:AssumeRole", "sts:TagSession"]);
  assert.deepEqual(trust.Principal, { AWS: { "Fn::GetAtt": [lambdaRoleId("broker"), "Arn"] } });
  assert.deepEqual(trust.Condition, { Null: { "aws:RequestTag/gh_user_id": "false" } });
});

test("user poller role: receive/delete on the tagged user's queues only, one per machine", () => {
  const statements = policyFor(userPollerId());
  assert.equal(statements.length, 1);
  assert.deepEqual(statements[0].Action, ["sqs:ReceiveMessage", "sqs:DeleteMessage"]);
  const own = "werkmeister-ingest-${aws:PrincipalTag/gh_user_id}";
  const names = statements[0].Resource.map((r) => arnText(r).replace(/^.*?:(?=werkmeister-)/, ""));
  assert.deepEqual(names, [own, `${own}-*`]);

  // The names as IAM reads them for user 583: the tag filled in, `*` any text.
  const patterns = names.map(
    (n) => new RegExp(`^${n.replace("${aws:PrincipalTag/gh_user_id}", "583").replace("*", ".*")}$`),
  );
  const reaches = (queue) => patterns.some((p) => p.test(`werkmeister-ingest-${queue}`));
  const uuid = "0b9c1d7e-1111-4222-8333-444455556666";
  for (const mine of ["583", `583-${uuid}`]) assert.ok(reaches(mine), mine);
  for (const other of ["5831", `5831-${uuid}`, `58-${uuid}`, `1583-${uuid}`, uuid])
    assert.ok(!reaches(other), other);
});

test("broker: public URL; owners, table, DLQ and role in env; no Scan, no reserved concurrency", () => {
  template.resourceCountIs("AWS::Lambda::Url", 2);
  template.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "broker.handler",
    Runtime: "nodejs22.x",
    ReservedConcurrentExecutions: Match.absent(),
    Environment: {
      Variables: {
        ALLOWED_OWNERS: { Ref: "AllowedOwners" },
        TABLE_NAME: Match.anyValue(),
        DLQ_ARN: { "Fn::GetAtt": [queueId(true), "Arn"] },
        QUEUE_PREFIX: "werkmeister-ingest-",
        POLLER_ROLE_ARN: { "Fn::GetAtt": [userPollerId(), "Arn"] },
      },
    },
  });
  const statements = policyFor(lambdaRoleId("broker"));
  const actions = statements.flatMap((s) => [s.Action].flat());
  assert.ok(!actions.includes("dynamodb:Scan"));
  const sqsStmt = statements.find((s) => [s.Action].flat().includes("sqs:CreateQueue"));
  assert.match(arnText(sqsStmt.Resource), /:werkmeister-ingest-\*$/);
  assert.deepEqual(
    statements.filter((s) => [s.Action].flat().includes("sqs:DeleteQueue")),
    [sqsStmt],
  );
  const sts = statements.find((s) => [s.Action].flat().includes("sts:AssumeRole"));
  assert.deepEqual(sts.Resource, { "Fn::GetAtt": [userPollerId(), "Arn"] });
});

test("ingest Lambda: can send to per-user queues and query/delete subscriptions, nothing broader", () => {
  const statements = policyFor(lambdaRoleId("handler"));
  const send = statements.find(
    (s) => s.Action === "sqs:SendMessage" && arnText(s.Resource).endsWith(":werkmeister-ingest-*"),
  );
  assert.ok(send);
  const dynamo = statements
    .flatMap((s) => [s.Action].flat())
    .filter((a) => a.startsWith("dynamodb:"));
  assert.deepEqual(dynamo.sort(), [
    "dynamodb:BatchWriteItem",
    "dynamodb:DeleteItem",
    "dynamodb:Query",
  ]);
});

test("ingest and broker may query the byUser index (a revoke drops every row of a user)", () => {
  for (const file of ["handler", "broker"]) {
    const stmt = policyFor(lambdaRoleId(file)).find((s) =>
      [s.Action].flat().includes("dynamodb:Query"),
    );
    const resources = [stmt.Resource].flat().map((r) => JSON.stringify(r));
    assert.ok(
      resources.some((r) => r.includes("/index/*")),
      `${file}: ${resources.join(", ")}`,
    );
  }
});

test("outputs include the broker URL and table name", () => {
  template.hasOutput("BrokerUrl", {});
  template.hasOutput("SubscriptionsTable", {});
});

/** The resolved text of an ARN built with Fn::Join, with intrinsic parts dropped. */
function arnText(resource) {
  return resource["Fn::Join"][1].filter((p) => typeof p === "string").join("");
}

function userPollerId() {
  const ids = Object.keys(template.findResources("AWS::IAM::Role")).filter((k) =>
    k.startsWith("UserPoller"),
  );
  assert.equal(ids.length, 1);
  return ids[0];
}

function userPollerRole() {
  return template.findResources("AWS::IAM::Role")[userPollerId()];
}

/** The execution role of the Lambda whose handler file is `file` (`handler` or `broker`). */
function lambdaRoleId(file) {
  const fn = Object.values(template.findResources("AWS::Lambda::Function")).find(
    (f) => f.Properties.Handler === `${file}.handler`,
  );
  return fn.Properties.Role["Fn::GetAtt"][0];
}

/** Every statement of the inline policies attached to `roleId`. */
function policyFor(roleId) {
  return Object.values(template.findResources("AWS::IAM::Policy"))
    .filter((p) => JSON.stringify(p.Properties.Roles ?? []).includes(roleId))
    .flatMap((p) => p.Properties.PolicyDocument.Statement);
}
