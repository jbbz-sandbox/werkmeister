import { fileURLToPath } from "node:url";
import { CfnOutput, CfnParameter, Duration, Stack } from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as sqs from "aws-cdk-lib/aws-sqs";

const LAMBDA_DIR = fileURLToPath(new URL("../lambda", import.meta.url));
const FOURTEEN_DAYS = Duration.days(14);
/**
 * Queues are `werkmeister-ingest-<github user id>-<machine id>`, created by the broker at runtime;
 * a client from before SW-1554 sends no machine id and gets `werkmeister-ingest-<github user id>`.
 */
export const USER_QUEUE_PREFIX = "werkmeister-ingest-";
/** The STS session tag the broker sets; the poller role's policy reads it back. */
export const USER_TAG = "gh_user_id";

/**
 * GitHub App webhook → Lambda function URL → SQS (+ DLQ), and the receive/delete-only poller user.
 *
 * Multi-user path (docs/superpowers/specs/2026-12-02-github-ingest-auth-design.md): a broker
 * Lambda trades a GitHub App user token for 1-hour keys on the poller role, scoped by session
 * tag to the caller's own queues (one per machine, SW-1554), and a Subscriptions table maps each
 * repo to the machines of the users who can read it. The single-user queue and IAM user stay until
 * every machine has moved.
 */
export class IngestStack extends Stack {
  /**
   * @param {import("constructs").Construct} scope
   * @param {string} id
   * @param {import("aws-cdk-lib").StackProps} [props]
   */
  constructor(scope, id, props) {
    super(scope, id, props);

    const secret = new CfnParameter(this, "WebhookSecret", {
      type: "String",
      noEcho: true,
      minLength: 20,
      description: "The GitHub App's webhook secret.",
    });
    // Empty by default so an existing deploy updates without it; the broker refuses everyone then.
    const allowed = new CfnParameter(this, "AllowedUserIds", {
      type: "String",
      default: "",
      allowedPattern: "^([0-9]+(,[0-9]+)*)?$",
      description: "Comma-separated GitHub numeric user ids allowed to sign in at the broker.",
    });

    const dlq = new sqs.Queue(this, "Dlq", { retentionPeriod: FOURTEEN_DAYS });
    const queue = new sqs.Queue(this, "Queue", {
      retentionPeriod: FOURTEEN_DAYS,
      // One pr watch pass shells out to gh per PR file; 30 s would redeliver mid-pass.
      visibilityTimeout: Duration.seconds(120),
      deadLetterQueue: { queue: dlq, maxReceiveCount: 5 },
    });

    // Provisioned 1/1: DynamoDB's always-free allowance covers provisioned capacity, and it is
    // unclear whether it covers on-demand. A handful of users and repos is a few dozen rows.
    const table = new dynamodb.Table(this, "Subscriptions", {
      partitionKey: { name: "repo", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "user_id", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PROVISIONED,
      readCapacity: 1,
      writeCapacity: 1,
      // TTL deletes late (up to a day or two); readers also filter on expires_at.
      timeToLiveAttribute: "expires_at",
    });
    table.addGlobalSecondaryIndex({
      indexName: "byUser",
      partitionKey: { name: "user_id", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "repo", type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.KEYS_ONLY,
      readCapacity: 1,
      writeCapacity: 1,
    });

    // Every per-user queue, and the policy-variable form scoped to the caller's own ones.
    const userQueues = this.formatArn({ service: "sqs", resource: `${USER_QUEUE_PREFIX}*` });
    const ownQueue = this.formatArn({
      service: "sqs",
      resource: `${USER_QUEUE_PREFIX}\${aws:PrincipalTag/${USER_TAG}}`,
    });

    const fn = new lambda.Function(this, "Ingest", {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: "handler.handler",
      code: lambda.Code.fromAsset(LAMBDA_DIR),
      timeout: Duration.seconds(10),
      memorySize: 128,
      environment: {
        WEBHOOK_SECRET: secret.valueAsString,
        QUEUE_URL: queue.queueUrl,
        TABLE_NAME: table.tableName,
      },
    });
    queue.grantSendMessages(fn);
    // Fan-out: look up a repo's subscribers, send to their queues, drop rows on uninstall.
    // Not grantReadWriteData: that adds Scan, PutItem, UpdateItem and the stream reads.
    table.grant(fn, "dynamodb:Query", "dynamodb:DeleteItem", "dynamodb:BatchWriteItem");
    fn.addToRolePolicy(
      new iam.PolicyStatement({ actions: ["sqs:SendMessage"], resources: [userQueues] }),
    );
    // Public on purpose: the HMAC check in the handler is the trust boundary.
    const url = fn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

    // Not grantConsumeMessages: that also grants GetQueueAttributes, ChangeMessageVisibility, GetQueueUrl.
    // No access key here either: a CloudFormation output would show its secret.
    const poller = new iam.User(this, "Poller", { userName: "werkmeister-github-ingest-poller" });
    poller.addToPolicy(
      new iam.PolicyStatement({
        actions: ["sqs:ReceiveMessage", "sqs:DeleteMessage"],
        resources: [queue.queueArn],
      }),
    );

    // Public on purpose: the broker checks the caller's GitHub token and AllowedUserIds itself.
    // No reserved concurrency: new accounts often can't reserve any without a quota increase.
    const broker = new lambda.Function(this, "Broker", {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: "broker.handler",
      code: lambda.Code.fromAsset(LAMBDA_DIR),
      timeout: Duration.seconds(30),
      memorySize: 128,
      environment: {
        ALLOWED_USER_IDS: allowed.valueAsString,
        TABLE_NAME: table.tableName,
        DLQ_ARN: dlq.queueArn,
        QUEUE_PREFIX: USER_QUEUE_PREFIX,
      },
    });
    const brokerRole = /** @type {iam.IRole} */ (broker.role);
    // Find the caller's rows by the byUser index, then replace them.
    table.grant(
      broker,
      "dynamodb:Query",
      "dynamodb:BatchWriteItem",
      "dynamodb:PutItem",
      "dynamodb:DeleteItem",
    );
    broker.addToRolePolicy(
      new iam.PolicyStatement({
        // CreateQueue is idempotent for matching attributes; GetQueueUrl covers a rerun;
        // DeleteQueue removes the queue of a machine unused for 15 days.
        actions: [
          "sqs:CreateQueue",
          "sqs:GetQueueUrl",
          "sqs:SetQueueAttributes",
          "sqs:DeleteQueue",
        ],
        resources: [userQueues],
      }),
    );
    const brokerUrl = broker.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

    // One role for every user; the session tag the broker sets picks the queue. Only the broker
    // may assume it, and only with the tag, so a caller can't reach another user's queue.
    const userPoller = new iam.Role(this, "UserPoller", {
      assumedBy: new iam.ArnPrincipal(brokerRole.roleArn)
        .withConditions({ Null: { [`aws:RequestTag/${USER_TAG}`]: "false" } })
        .withSessionTags(),
      maxSessionDuration: Duration.hours(1),
      description: "Receive/delete on the caller's own werkmeister-ingest-<id> queues.",
    });
    userPoller.addToPolicy(
      new iam.PolicyStatement({
        actions: ["sqs:ReceiveMessage", "sqs:DeleteMessage"],
        // The "-" keeps user 583 out of user 5831's queues.
        resources: [ownQueue, `${ownQueue}-*`],
      }),
    );
    broker.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["sts:AssumeRole", "sts:TagSession"],
        resources: [userPoller.roleArn],
      }),
    );
    broker.addEnvironment("POLLER_ROLE_ARN", userPoller.roleArn);

    new CfnOutput(this, "FunctionUrl", { value: url.url });
    new CfnOutput(this, "QueueUrl", { value: queue.queueUrl });
    new CfnOutput(this, "DlqUrl", { value: dlq.queueUrl });
    new CfnOutput(this, "PollerUser", { value: poller.userName });
    new CfnOutput(this, "BrokerUrl", { value: brokerUrl.url });
    new CfnOutput(this, "SubscriptionsTable", { value: table.tableName });
  }
}
