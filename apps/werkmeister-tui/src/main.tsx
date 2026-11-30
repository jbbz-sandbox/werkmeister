// Throwaway spike: the VS Code workspace cards in a terminal, on Bun + OpenTUI.
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { App } from "./app.tsx";
import { load, run } from "./data.ts";

const renderer = await createCliRenderer({ exitOnCtrlC: true });
createRoot(renderer).render(<App load={load} run={run} />);
