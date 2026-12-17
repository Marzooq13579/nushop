export function productPage<T>(products: T[], page: number, all = false) {
  const size = 3;
  const count = products.length;
  const pages = Math.ceil(count / size);
  const start = all ? 0 : page * size;
  const end = all ? count : Math.min(count, start + size);
  return { size, count, pages, start, end, items: products.slice(start, end) };
}

// A failed edit must not replace the last usable set of filters.
export function previousSearch(turns: { data?: { status: string; query?: unknown } }[]) {
  for (let i = turns.length - 1; i >= 0; i--) {
    const data = turns[i].data;
    if (!data || data.status === 'clarify' || data.status === 'unsupported') continue;
    return data.status === 'matched' || data.status === 'empty' ? data.query : undefined;
  }
}
