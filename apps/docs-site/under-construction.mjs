/** Whether a page shows the under-construction barricade: not the home page, and not yet approved. */
export function showsBarricade(frontmatter) {
  // Strict: a typo such as `approved: yes` keeps the sign up rather than hiding an unreviewed page.
  return frontmatter.layout !== "home" && frontmatter.approved !== true;
}
