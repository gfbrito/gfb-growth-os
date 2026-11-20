/** fetch que lança em resposta não-ok (o corpo {error} não vira lista vazia; FE-4, UX-3). */
export async function getJson<T = any>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data && (data.error || data.message)) || `Erro ${res.status}`);
  return data as T;
}
