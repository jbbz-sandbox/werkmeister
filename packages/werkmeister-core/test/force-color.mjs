// Imported first by a test that asserts ANSI codes: colors.js reads FORCE_COLOR once, at load,
// and a test's stdout is a pipe, where colour is otherwise off (SW-1132).
process.env.FORCE_COLOR = "1";
