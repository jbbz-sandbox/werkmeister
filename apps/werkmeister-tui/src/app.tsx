import { useKeyboard, useRenderer } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import type { WsNode } from "werkmeister-vscode/src/build-tree.ts";

/** build-tree.ts colours nodes with VS Code theme ids; a terminal needs real colours. */
const COLORS: Record<string, string> = {
  "charts.green": "#3fb950",
  "charts.yellow": "#d29922",
  "charts.purple": "#a371f7",
  "charts.blue": "#58a6ff",
  errorForeground: "#f85149",
  disabledForeground: "#6e7681",
};
const DIM = "#6e7681";
const color = (id?: string) => (id && COLORS[id]) || undefined;

type Action = "pause" | "resume";

export interface AppProps {
  /** One poll: the same tree the VS Code view renders. */
  load: () => Promise<WsNode[]>;
  /** Run a lifecycle action in a workspace folder; resolves to a one-line result. */
  run: (action: Action, cwd: string) => Promise<string>;
  intervalMs?: number;
}

export function App({ load, run, intervalMs = 5000 }: AppProps) {
  const renderer = useRenderer();
  const [nodes, setNodes] = useState<WsNode[]>([]);
  const [sel, setSel] = useState(0);
  const [note, setNote] = useState("loading…");
  const loading = useRef(false);

  const refresh = async () => {
    // Skip an overlapping poll rather than queueing, as the VS Code view does.
    if (loading.current) return;
    loading.current = true;
    try {
      setNodes(await load());
      setNote((n) => (n === "loading…" ? "" : n));
    } catch (e) {
      setNote(`load failed: ${(e as Error).message}`);
    } finally {
      loading.current = false;
    }
  };

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), intervalMs);
    return () => clearInterval(t);
  }, []);

  const act = async (action: Action) => {
    const ws = nodes[sel]?.workspace;
    if (!ws) return;
    setNote(`${action} ${ws.name}…`);
    setNote(await run(action, ws.path).catch((e) => `${action} failed: ${(e as Error).message}`));
    void refresh();
  };

  useKeyboard((key) => {
    const last = Math.max(0, nodes.length - 1);
    if (key.name === "q" || key.name === "escape") renderer.destroy();
    else if (key.name === "up" || key.name === "k") setSel((s) => Math.max(0, s - 1));
    else if (key.name === "down" || key.name === "j") setSel((s) => Math.min(last, s + 1));
    else if (key.name === "p") void act("pause");
    else if (key.name === "r") void act("resume");
    else if (key.name === "return") {
      const a = nodes[sel]?.card?.action;
      if (a === "pause" || a === "resume") void act(a);
      // shortcut: Start opens an interactive agent session, which needs a terminal of its own; wire it to a Zed task if this graduates.
      else if (a === "start") setNote("start needs its own terminal; not wired in this spike");
    }
  });

  return (
    <box flexDirection="column" width="100%" height="100%">
      <scrollbox flexGrow={1}>
        {nodes.map((n, i) => (
          <Card key={n.id} node={n} selected={i === sel} />
        ))}
        {nodes.length === 0 && note === "" ? <text fg={DIM}>No workspaces.</text> : null}
      </scrollbox>
      <text fg={DIM}>
        ↑↓ select · enter {nodes[sel]?.card?.action ?? "—"} · p pause · r resume · q quit
      </text>
      <text>{note || " "}</text>
    </box>
  );
}

function Card({ node, selected }: { node: WsNode; selected: boolean }) {
  const c = node.card;
  return (
    <box
      border
      borderColor={selected ? "#58a6ff" : "#30363d"}
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
    >
      {/* The name is a text line, not the border title: a title wider than the box is dropped. */}
      <text>
        {selected ? "▸ " : "  "}
        {node.label}
      </text>
      <text>
        <span fg={color(node.icon.color)}>{c?.state ?? node.description}</span>
        {c?.issueId ? <span fg={DIM}> · {c.issueId}</span> : null}
        {c?.phase ? <span fg={DIM}> · {c.phase}</span> : null}
      </text>
      {c?.activity ? <text fg={color(c.activity.color)}>{c.activity.text}</text> : null}
      {c?.needs.map((need) => (
        <text key={need} fg={COLORS["charts.yellow"]}>
          {need}
        </text>
      ))}
      {c?.crash ? <text fg={COLORS.errorForeground}>{c.crash}</text> : null}
      {c?.meta ? <text fg={DIM}>{c.meta}</text> : null}
    </box>
  );
}
