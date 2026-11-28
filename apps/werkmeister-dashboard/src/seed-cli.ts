/**
 * `dashboard-seed.js <home>`: seeds an empty temp HOME for `werkmeister workspace serve --dashboard`.
 * Serve runs this from the worktree's built dist in a locked container (SW-1162), so the seed is the
 * branch's own, not the running CLI's.
 */
import { seedDashboardHome } from "werkmeister-core/dashboard_seed";

const home = process.argv[2];
if (!home) {
  console.error("usage: dashboard-seed.js <home>");
  process.exit(2);
}
seedDashboardHome(home);
