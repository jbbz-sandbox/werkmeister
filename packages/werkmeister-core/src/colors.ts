/**
 * ANSI colour/style constants for the developer werkmeister CLI.
 *
 * The single ANSI definition site -- import from here rather than
 * re-declaring RED/BOLD/RESET locally.
 */

// Colour only where it shows (SW-1132): a TTY that reports colours (which honours NO_COLOR),
// or a pipe with FORCE_COLOR set and not "0". A pipe or a log file otherwise gets plain text.
const on = process.stdout.isTTY
  ? process.stdout.hasColors()
  : !!process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0";
const sgr = (code: string) => (on ? `\x1b[${code}m` : "");

export const RED = sgr("31");
export const GREEN = sgr("32");
export const YELLOW = sgr("33");
export const BLUE = sgr("34");
export const MAGENTA = sgr("35");
export const CYAN = sgr("36");
export const BOLD = sgr("1");
export const DIM = sgr("2");
export const RESET = sgr("0");

/** Grouped form (`Colors.RED`, ...). */
export const Colors = { RED, GREEN, YELLOW, BLUE, MAGENTA, CYAN, BOLD, DIM, RESET } as const;
