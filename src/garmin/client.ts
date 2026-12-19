const BASE = "https://personal.connectapi.garmin.com";
const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
export class GarminError extends Error {
  constructor(public status: number, message: string, public retryAfter?: string) {
    super(message); this.name = "GarminError";
  }
}
type Fetcher = typeof fetch;
// Calling the native Workers fetch as a property on a class can bind an
// invalid receiver. Keep it as a regular global call inside an arrow function.
const workerFetch:Fetcher = (input, init) => fetch(input, init);
export class GarminClient {
  private token?: { value: string; expires: number };
  private pending?: Promise<string>;
  constructor(private readonly key: string, private readonly request: Fetcher = workerFetch) {}
  private async fetchGarmin(stage: "token exchange" | "data request", url: string, init: RequestInit): Promise<Response> {
    try { return await this.request(url, init); }
    catch(error) {
      const names=["TypeError","TimeoutError","AbortError","NetworkError","NotSupportedError"];
      const kind=error instanceof Error && names.includes(error.name) ? error.name : "Error";
      throw new GarminError(502, "Garmin "+stage+" failed ("+kind+").");
    }
  }
  private async issueToken(): Promise<string> {
    if (!this.key) throw new GarminError(503, "Garmin API key not configured.");
    const res = await this.fetchGarmin("token exchange", BASE + TOKEN_PATH, {
      method: "POST", headers: { Authorization: "ApiKey " + this.key.trim(), Accept: "*/*" },
      redirect: "manual", signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) throw new GarminError(res.status, "Garmin token exchange failed (HTTP "+res.status+").", res.headers.get("Retry-After") ?? undefined);
    const body = (await res.text()).trim();
    let value = body;
    let seconds = 86400;
    if (body.startsWith("{")) {
      const parsed = JSON.parse(body);
      value = parsed.access_token ?? parsed.accessToken ?? parsed.token;
      if (typeof parsed.expires_in === "number") seconds = Math.min(seconds, parsed.expires_in);
    } else if (body.startsWith('"')) {
      try { value=JSON.parse(body); } catch { throw new GarminError(502, "Garmin returned an invalid token response."); }
    }
    if (typeof value !== "string" || !value || /\s/.test(value)) throw new GarminError(502, "Garmin returned an invalid token.");
    try {
      const payload = value.split(".")[1];
      const exp = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))).exp;
      if (typeof exp === "number") seconds = Math.min(seconds, exp - Date.now()/1000);
    } catch { /* opaque token */ }
    this.token = { value, expires: Date.now() + Math.max(0, seconds - 120) * 1000 };
    return value;
  }
  private async getToken(): Promise<string> {
    if (this.token && this.token.expires > Date.now()) return this.token.value;
    if (!this.pending) this.pending = this.issueToken().finally(() => { this.pending = undefined; });
    return this.pending;
  }
  async get(path: string, query: Record<string, string | number | boolean | undefined> = {}): Promise<unknown> {
    if (!/^\/[a-z][a-z0-9-]*-service\/[a-zA-Z0-9/_-]+$/.test(path)) throw new GarminError(400, "Invalid API path.");
    const url = new URL(BASE + path);
    for (const [k,v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    for (let attempt=0; attempt<2; attempt++) {
      const token = await this.getToken();
      const res = await this.fetchGarmin("data request", url.href, { headers: { Authorization: "Bearer " + token, Accept: "*/*" }, redirect: "manual", signal: AbortSignal.timeout(30000) });
      if (res.status === 401 && attempt === 0) {
        if (this.token?.value === token) this.token = undefined;
        continue;
      }
      if (res.status === 204) return null;
      if (!res.ok) throw new GarminError(res.status, res.status === 429 ? "Garmin rate limit reached; retry later." : "Garmin data request failed (HTTP "+res.status+").", res.headers.get("Retry-After") ?? undefined);
      try { return await res.json(); } catch { throw new GarminError(502, "Garmin returned invalid JSON."); }
    }
    throw new GarminError(401, "Garmin credentials rejected.");
  }
}
let instance: GarminClient | undefined;
let currentKey: string | undefined;
export function getGarminClient(key: string) {
  if (!instance || currentKey !== key) { instance = new GarminClient(key); currentKey = key; }
  return instance;
}
