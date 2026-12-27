/**
 * SW-1055: probe.sh's `mysql` case, run as the forwards container's healthcheck runs it,
 * against a server that speaks MySQL's first packet.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { WIRE_PROBES } from "werkmeister-core/k8s";

const PROBE = fileURLToPath(
  new URL("../../../infra/compose/k8s-port-forward/probe.sh", import.meta.url),
);

/** Run probe.sh on one `mysql` forward to a server that sends *hello* on connect. */
async function probe(hello: Buffer) {
  const chunks: Buffer[] = [];
  const srv = net.createServer((sock) => {
    sock.on("error", () => {});
    // A real server closes once it has refused the login.
    sock.on("data", (c: Buffer) => {
      chunks.push(c);
      sock.end();
    });
    sock.write(hello);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-mysql-"));
  const table = path.join(dir, "forwards");
  const { port } = srv.address() as net.AddressInfo;
  fs.writeFileSync(table, `db|${port}|3306|default|db|mysql\n`);
  try {
    const env = { PATH: process.env.PATH, FORWARDS_FILE: table };
    const run = await new Promise<{ code: number; out: string }>((resolve) =>
      execFile("bash", [PROBE], { env }, (err, out) =>
        resolve({ code: err ? Number(err.code) : 0, out: out.trim() }),
      ),
    );
    return { ...run, got: Buffer.concat(chunks) };
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("probe.sh mysql", () => {
  it("passes on a greeting and answers with the login the wire probe sends", async () => {
    const r = await probe(Buffer.from([0x4a, 0, 0, 0, 0x0a, ...Buffer.from("8.4.13\0")]));
    expect(r).toMatchObject({ code: 0, out: "db:mysql:greeting" });
    expect(r.got).toEqual(WIRE_PROBES.mysql.bye);
  });

  it("fails on an error packet", async () => {
    const r = await probe(Buffer.from([0x6e, 0, 0, 0, 0xff, 0x69, 0x04]));
    expect(r).toMatchObject({ code: 1, out: "db:mysql:fail" });
    expect(r.got).toHaveLength(0);
  });
});
