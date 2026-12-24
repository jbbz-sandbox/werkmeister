/** `?theme=light|dark` from `location.search`; null leaves the browser preference in charge. */
export function themeParam(search: string): "light" | "dark" | null {
  const theme = new URLSearchParams(search).get("theme");
  return theme === "light" || theme === "dark" ? theme : null;
}
