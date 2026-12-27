import { useRef, useState } from "react";
import { Css } from "./style.js";

const CSS = `
  .attach-hint {
    display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 8px 14px; font-size: 12px;
  }
  .attach-hint code { font-family: var(--sd-mono); overflow-wrap: anywhere; }
`;

/**
 * The command that shows a session a button opened in tmux: off macOS no window appears (SW-1587).
 * The Copy button takes its look from the `.btn` rule of the surface around it.
 */
export function AttachHint({ command }: { command: string }) {
  const code = useRef<HTMLElement>(null);
  const [label, setLabel] = useState("Copy");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setLabel("Copied");
    } catch {
      // A plain-http page has no clipboard, and an MCP App frame may refuse it.
      if (code.current) window.getSelection()?.selectAllChildren(code.current);
      setLabel("Selected, now copy it");
    }
  };
  return (
    <output className="attach-hint">
      <Css id="attach-hint" css={CSS} />
      <span>
        Attach to it: <code ref={code}>{command}</code>
      </span>
      <button type="button" className="btn" onClick={() => void copy()}>
        {label}
      </button>
    </output>
  );
}
