for (let attempt = 1; attempt <= 3; attempt++)
  await fetch(url, { signal: AbortSignal.timeout(2000) });
