/**
 * Small JSON helpers shared by client pages that talk to auth APIs.
 * Keeps response parsing consistent and avoids repeating cast boilerplate.
 */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

export function messageFromPayload(
  payload: Record<string, unknown> | null,
  fallback: string,
): string {
  return typeof payload?.message === "string" ? payload.message : fallback;
}

export async function readJsonRecord(response: Response): Promise<Record<string, unknown> | null> {
  const data: unknown = await response.json().catch(() => null);
  return asRecord(data);
}
