import { serviceError, unreachable } from "./errors";

type Service = "agent" | "payment service";

/**
 * fetch() for our own services that only ever fails with a plain sentence:
 * offline, service down, busy, out of date, needs the admin token, or the service's own words.
 */
export async function callJson<T>(service: Service, url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error(unreachable(service));
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || body === null) throw new Error(serviceError(service, res.ok ? 502 : res.status, body?.error));
  return body;
}
