/**
 * werkmeister internal acp [-- <agent> [args...]]
 *
 * The ACP relay (spike): an ACP client (Zed, Multicoder in VS Code) runs this in place of its
 * agent. It runs the agent (`claude-agent-acp` unless one follows `--`), passes every message
 * through untouched, and sends one-line activity to the daemon, which pushes it to the UIs, and
 * the conversation, which the daemon keeps in memory (`acp_conversation: false` stops that).
 * The editor still owns the session, so `/remote-control` works as it does without the relay.
 *
 * stdout carries ACP and nothing else: every word this command says goes to stderr.
 * main.ts hands it raw argv, so the agent's own flags never reach commander.
 */

import { runAcpRelay } from "werkmeister-core/acp_relay";
import { loadConfig } from "werkmeister-core/config";
import { acpActivitySender } from "werkmeister-core/daemon_client";

export const DEFAULT_AGENT = "claude-agent-acp";

const USAGE = `usage: werkmeister internal acp [-- <agent> [args...]]

Runs an ACP agent for an ACP client (Zed, Multicoder) and relays every message untouched,
sending what the agent is doing, and the conversation, to the werkmeister daemon for the
Workspaces views.
The agent defaults to ${DEFAULT_AGENT} (npm install -g @agentclientprotocol/claude-agent-acp).
`;

/** The agent command and its arguments: everything after `--`, else the default. */
export function agentOf(argv: string[]): { command: string; args: string[] } | "help" {
  if (argv[0] === "-h" || argv[0] === "--help") return "help";
  const rest = argv[0] === "--" ? argv.slice(1) : argv;
  const [command = DEFAULT_AGENT, ...args] = rest;
  return { command, args };
}

/** `acp_conversation` in config.yaml: on when absent. A typo or an unreadable file means off, never more sent than asked. */
export function conversationOn(): boolean {
  try {
    const value = loadConfig()["acp_conversation"];
    return value === undefined || value === true;
  } catch {
    return false;
  }
}

export async function run(argv: string[]): Promise<void> {
  const agent = agentOf(argv);
  if (agent === "help") {
    process.stderr.write(USAGE);
    return;
  }
  const sender = acpActivitySender();
  const code = await runAcpRelay({
    ...agent,
    cwd: process.cwd(),
    input: process.stdin,
    output: process.stdout,
    emit: sender.send,
    emitEntry: conversationOn() ? sender.sendEntry : undefined,
  });
  await sender.flush();
  process.exit(code);
}
