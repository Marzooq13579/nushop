/**
 * Calculate zero-based slice bounds for grouped product cards. The end is exclusive and pages
 * still describes the paged view when all items are shown.
 *
 * @example
 * Input: productPage(["A","B","C"], 1, false, 2)
 * Output: { size: 2, count: 3, pages: 2, start: 2, end: 3, items: ["C"] }
 *
 * @example
 * Input: productPage(["A","B"], 0, true, 1)
 * Output: { size: 1, count: 2, pages: 2, start: 0, end: 2, items: ["A","B"] }
 */
export function productPage<T>(products: T[], page: number, all = false, size = 3) {
  const count = products.length;
  const pages = Math.ceil(count / size);
  const start = all ? 0 : page * size;
  const end = all ? count : Math.min(count, start + size);
  return { size, count, pages, start, end, items: products.slice(start, end) };
}

// A failed edit must not replace the last usable set of filters.
/**
 * Find the latest reusable search without sending the whole chat history. An empty search still
 * has filters the shopper may want to relax.
 *
 * Flow: Walk backwards past missing replies, clarifications and unsupported edits. Return a
 * matched or empty plan. Stop on a completed non-search turn so older filters cannot leak into
 * a new topic.
 *
 * @example
 * Input: Turns with data statuses matched (query Q), then clarify
 * Output: Q
 *
 * @example
 * Input: Turns with statuses matched, then answered
 * Output: undefined because the policy answer ends the product chain.
 */
export function previousSearch(turns: { data?: { status: string; query?: unknown } }[]) {
  for (let i = turns.length - 1; i >= 0; i--) {
    const data = turns[i].data;
    if (!data || data.status === 'clarify' || data.status === 'unsupported') continue;
    return data.status === 'matched' || data.status === 'empty' ? data.query : undefined;
  }
}
