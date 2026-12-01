// SW-1296: `issue view --attachments` stopped at the first failed save and had no test.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { saveAttachments } from "../issue.js";

const tmps: string[] = [];
afterEach(() => {
  for (const t of tmps.splice(0)) fs.rmSync(t, { recursive: true, force: true });
});
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "issue-att-"));
  tmps.push(d);
  return d;
};

const att = (id: string, filename: string) => ({ id, filename, size: 1, mimeType: "text/plain" });
const issue = {
  ref: "SW-9",
  attachments: [att("1", "a.txt"), att("2", "b.txt"), att("3", "c.txt")],
};

describe("saveAttachments", () => {
  it("a tracker that can't download is an error", async () => {
    expect(await saveAttachments({ label: "GitHub" }, issue, tmp())).toEqual([
      { level: "error", text: "GitHub issues have no attachments; files are linked in the body." },
    ]);
  });

  it("an issue with none says so", async () => {
    const lines = await saveAttachments(
      { label: "Jira", downloadAttachment: async () => "x" },
      { ref: "SW-9", attachments: [] },
      tmp(),
    );
    expect(lines).toEqual([{ level: "info", text: "SW-9 has no attachments." }]);
  });

  it("an error partway is reported and the rest are still saved", async () => {
    const dir = tmp();
    const tracker = {
      label: "Jira",
      downloadAttachment: async (a: { id: string; filename: string }) => {
        if (a.id === "2") throw new Error("HTTP 500");
        const p = path.join(dir, a.filename);
        fs.writeFileSync(p, a.id);
        return p;
      },
    };
    expect(await saveAttachments(tracker, issue, dir)).toEqual([
      { level: "success", text: `Saved ${path.join(dir, "a.txt")}` },
      { level: "error", text: "Could not save b.txt from SW-9: HTTP 500" },
      { level: "success", text: `Saved ${path.join(dir, "c.txt")}` },
    ]);
  });

  it("one saved as <id>-name by an earlier run is named, not downloaded", async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "1-a.txt"), "1");
    const asked: string[] = [];
    const tracker = {
      label: "Jira",
      downloadAttachment: async (a: { id: string }) => {
        asked.push(a.id);
        return path.join(dir, `${a.id}`);
      },
    };
    const lines = await saveAttachments(
      tracker,
      { ref: "SW-9", attachments: [att("1", "a.txt")] },
      dir,
    );
    expect(lines).toEqual([{ level: "info", text: `Already saved ${path.join(dir, "1-a.txt")}` }]);
    expect(asked).toEqual([]);
  });
});
