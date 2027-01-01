/** The Workspaces view's stylesheet, kept apart from view.ts so a script can render it without `vscode` (SW-1019). */
import { CARD_CSS } from "./cards.js";

/** `.w0{width:0%}` … `.w10{width:100%}`: the meter widths cards.ts names by class. */
const METER_WIDTHS = Array.from({ length: 11 }, (_, i) => `.w${i}{width:${i * 10}%}`).join("");

/** Theme variables only, so the cards follow whatever theme is active, live. */
export const VIEW_CSS = `
body{padding:4px 0;color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size)}
/* Tiles, bordered in a mix of the text colour: a theme's own panel border is often too faint to part them. */
.card{margin:0 8px 8px;padding:10px 12px;border:1px solid color-mix(in srgb,var(--vscode-foreground) 18%,transparent);border-radius:6px;display:flex;flex-direction:column;gap:3px}
/* SW-864: the tile whose session is in the active terminal. */
.card.in-terminal{border-color:var(--vscode-focusBorder);background:color-mix(in srgb,var(--vscode-focusBorder) 10%,transparent)}
.chip{margin-left:auto;padding:0 8px;border-radius:10px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);font-size:11px;font-weight:600;white-space:nowrap}
.card .row:has(.chip){flex-wrap:nowrap}
.card .row:has(.chip) .name{min-width:0}
.row{display:flex;flex-wrap:wrap;gap:2px 12px;align-items:baseline}
.name{font-weight:600}
.card,.name{overflow-wrap:anywhere}
.dim{color:var(--vscode-descriptionForeground)}
.pre{white-space:pre-wrap}
.svc{white-space:nowrap}
a{color:var(--vscode-textLink-foreground);text-decoration:none}
a:hover{color:var(--vscode-textLink-activeForeground);text-decoration:underline}
button{margin-top:2px;padding:3px 10px;border:1px solid var(--vscode-button-border,transparent);border-radius:2px;background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);font:inherit;cursor:pointer}
button:hover{background:var(--vscode-button-secondaryHoverBackground)}
button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
button.primary:hover{background:var(--vscode-button-hoverBackground)}
/* SW-865: a whole card as one line over its progress bar; the name takes the room and wraps before the state word is cut. */
button.slim{width:calc(100% - 16px);margin:0 8px 4px;padding:4px 12px;border:1px solid color-mix(in srgb,var(--vscode-foreground) 18%,transparent);border-radius:6px;background:none;color:inherit;flex-flow:row wrap;gap:0 6px;align-items:baseline;text-align:left}
.slim .name{flex:1;min-width:0}
.slim .name+span{white-space:nowrap}
.slim .stages{flex-basis:100%}
.chevron{flex:none;align-self:center;display:block;width:6px;height:6px;margin:0 2px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:translateY(-2px) rotate(45deg)}
.chevron.up{transform:translateY(2px) rotate(-135deg)}
/* The padding makes the small arrow easy to hit; the margins keep it where the closed line has it. */
button.toggle{align-self:center;margin:-8px -14px -8px -8px;padding:8px;border:0;background:none;color:inherit}
.toggle+.name{flex:1;min-width:0}
a.name{color:inherit}
a.name:hover{color:var(--vscode-textLink-activeForeground)}
a:focus-visible,button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
/* SW-961: one segment per stage; theme colours only, so it follows the theme. */
.stages{display:flex;gap:3px;margin:3px 0}
.stages span{flex:1;height:5px;border-radius:3px;background:color-mix(in srgb,var(--vscode-foreground) 18%,transparent)}
.stages .done{background:var(--vscode-charts-blue)}
.stages .current{background:color-mix(in srgb,var(--vscode-charts-blue) 40%,transparent)}
/* ACP relay (spike): the line the daemon pushes while the agent works. */
.live{font-size:12px}
.notice{margin:0 12px 8px;font-size:12px}
/* SW-1508: the row wraps between links, never inside "01 decisions.md". */
.outputs a{white-space:nowrap}
/* SW-1749: the review at the foot of a card; long names wrap, the counts and letters keep their column. */
.review{display:flex;flex-direction:column;gap:2px;margin-top:6px;padding-top:4px;border-top:1px solid color-mix(in srgb,var(--vscode-foreground) 18%,transparent)}
.review button,.review .line{flex:1;min-width:0;margin:0;padding:2px 4px;border:0;background:none;color:inherit;text-align:left}
.review .line{display:flex;gap:0 8px;align-items:baseline}
.review button:hover{background:var(--vscode-list-hoverBackground)}
.review .grow{flex:1;min-width:0}
.review .line .dim{white-space:nowrap}
.review .repo{margin-top:4px;font-weight:600}
.commit,.file{display:flex;align-items:baseline;gap:4px}
.file{padding:0 4px 0 29px}
/* Drawn here: the browser's own box is white in a dark theme. */
.review input{appearance:none;box-sizing:border-box;flex:none;display:grid;place-content:center;width:15px;height:15px;margin:0;align-self:center;border:1px solid var(--vscode-checkbox-border);border-radius:3px;background:var(--vscode-checkbox-background);cursor:pointer}
.review input:checked{border-color:var(--vscode-button-background);background:var(--vscode-button-background)}
.review input:checked::before{content:"";width:3px;height:7px;border:solid var(--vscode-button-foreground);border-width:0 2px 2px 0;transform:translateY(-1px) rotate(45deg)}
.fold{align-self:stretch;display:flex;padding:0 2px 0 1px;cursor:pointer}
.chevron.right{transform:translateX(-2px) rotate(-45deg)}
.file:has([aria-current]){background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground);outline:1px solid var(--vscode-contrastActiveBorder,transparent)}
/* On the selection colour, a light theme's hover and dim colours can't be read. */
.file [aria-current]:hover{background:none}
.file [aria-current] .dim{color:inherit}
/* Clears the pinned strip when a step scrolls its row into view. */
.review button{scroll-margin:60px 0 8px}
.review input:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:1px}
/* SW-1009: the strip stays pinned while the cards scroll under it; 2 rows at most: chips scroll sideways rather than wrap. */
.strip{position:sticky;top:0;z-index:1;margin:0 0 8px;padding:4px 12px;background:var(--vscode-sideBar-background);display:flex;flex-direction:column;gap:2px}
.strip .host{display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden}
.strip .chips{display:flex;gap:10px;white-space:nowrap;overflow-x:auto;scrollbar-width:thin}
.meter{position:relative;flex:none;width:48px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--vscode-foreground) 18%,transparent)}
.meter span{position:absolute;left:0;top:0;bottom:0;border-radius:3px}
.m-host{background:color-mix(in srgb,var(--vscode-charts-blue) 40%,transparent)}
.m-feat{background:var(--vscode-charts-blue)}
${METER_WIDTHS}
@media (max-width:260px){.meter{display:none}}
${CARD_CSS}`;
