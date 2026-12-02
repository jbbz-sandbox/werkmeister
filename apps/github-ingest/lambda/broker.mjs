// The broker's POST /session comes in a follow-up (design § 3). Until then the deployed URL
// answers 501, so nothing can get keys or a queue from it.

/** @returns {Promise<{ statusCode: number, body: string }>} */
export async function handler() {
  return { statusCode: 501, body: JSON.stringify({ error: "not implemented" }) };
}
