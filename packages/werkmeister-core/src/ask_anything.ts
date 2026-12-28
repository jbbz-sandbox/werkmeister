/** When and how an agent asks the person; a leaf module so icm's stage contracts and jit's AGENTS.md share it without an import cycle. */

// SW-1624: sw-1588 left a mid-stage decision at the end of a status update, to be asked "with" a later check.
export const askAnything = (tool: string) =>
  `Ask anything you need from the person through \`${tool}\`, in the turn you find out you need it`;

export const NOT_ASKED =
  "A question or a decision left in a reply, or announced for later, is not asked.";
