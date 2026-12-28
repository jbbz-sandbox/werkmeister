/** Where PRs stand in GitHub's merge queue (SW-1507). `gh pr list` and `gh pr view` can't say. */

type Run = (bin: string, args: string[]) => Promise<{ stdout: string }>;
type Reply = { data?: Record<string, { mergeQueueEntry?: { position?: number } | null } | null> };

/** Each queued PR's place, by URL, in one call. A PR in no queue has no entry; nor has any when the read fails. */
export async function queuePositions(urls: string[], run: Run): Promise<Map<string, number>> {
  const places = new Map<string, number>();
  if (!urls.length) return places;
  const asks = urls.map(
    (url, i) =>
      `p${i}: resource(url:${JSON.stringify(url)}) { ... on PullRequest { mergeQueueEntry { position } } }`,
  );
  try {
    // The exit code is left alone: one PR gh can't see fails the call, with the others still answered.
    const res = await run("gh", ["api", "graphql", "-f", `query={ ${asks.join(" ")} }`]);
    const { data } = JSON.parse(res.stdout) as Reply;
    for (const [i, url] of urls.entries()) {
      const place = data?.[`p${i}`]?.mergeQueueEntry?.position;
      if (typeof place === "number") places.set(url, place);
    }
  } catch {
    // Unread: the PRs show as open, which they are.
  }
  return places;
}
