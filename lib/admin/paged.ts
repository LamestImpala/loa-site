// Supabase answers at most 1,000 rows per request whatever .limit() says,
// and gives no sign that it stopped there. This reads on until a page comes
// back short or `max` rows are in hand. The query must sort by something
// unique, or rows can repeat or go missing between pages.
const PAGE = 1000;

type Answer = { data: unknown[] | null; error: { message: string } | null };

export async function loadPaged<T>(
  page: (from: number, to: number) => PromiseLike<Answer>,
  max: number
): Promise<{ data: T[]; error: { message: string } | null }> {
  const data: T[] = [];
  while (data.length < max) {
    const from = data.length;
    const size = Math.min(PAGE, max - from);
    const res = await page(from, from + size - 1);
    if (res.error) return { data: [], error: res.error };
    const rows = (res.data ?? []) as T[];
    data.push(...rows);
    if (rows.length < size) break;
  }
  return { data, error: null };
}
