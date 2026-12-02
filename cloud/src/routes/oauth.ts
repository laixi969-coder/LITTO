import { createPrivateKey, sign } from "node:crypto";
import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import { loginUser, setSessionCookie, createLoginState, consumeLoginState } from "../auth.ts";
import { config } from "../config.ts";
import { sign as signState, verifySig } from "../crypto.ts";
import { HttpError, sha256 } from "../util.ts";
import { verifyIdToken } from "../sso.ts";
import { assertNotSsoEnforced } from "../sso-policy.ts";

/**
 * P2 OAuth: GitHub, Google, Apple. Each is enabled only when its env credentials exist.
 * Endpoints are overridable via env so the flow can be tested against a local fake IdP.
 *   MILIMILI_OAUTH_GITHUB_ID/SECRET, MILIMILI_OAUTH_GOOGLE_ID/SECRET,
 *   MILIMILI_OAUTH_APPLE_ID (Services ID) / _TEAM_ID / _KEY_ID / _PRIVATE_KEY (PEM, ES256)
 */
export const oauth = new Hono();
const env = (k: string) => process.env[k];

type P = { id: string; clientId: string; authUrl: string; scope: string; exchange: (code: string, redirect: string, state: string) => Promise<{ email: unknown; subject: unknown; verified: boolean }> };
const appleIssuer = "https://appleid.apple.com";
const profileSchema = z.object({ email: z.string().trim().email().max(254), subject: z.string().refine(value => !!value.trim()), verified: z.literal(true) });
const accessTokenSchema = z.object({ access_token: z.string().min(1) });

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
async function providerJson<T>(url: string, options: RequestInit, schema: z.ZodType<T>) {
    const r = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(10_000) })
        .catch(() => { throw new HttpError(502, "oauth provider request failed"); });
    if (!r.ok) throw new HttpError(502, `oauth provider HTTP ${r.status}`);
    const raw: unknown = await r.json().catch(() => null);
    const result = schema.safeParse(raw);
    if (!result.success || raw && typeof raw === "object" && "error" in raw && raw.error) throw new HttpError(502, "invalid oauth provider response");
    return result.data;
}
function postForm(body: Record<string, string>): RequestInit {
    return { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: form(body) };
}

const providers = (): Record<string, P> => {
    const out: Record<string, P> = Object.create(null);
    if (env("MILIMILI_OAUTH_GITHUB_ID")) {
        const base = env("MILIMILI_OAUTH_GITHUB_BASE") ?? "https://github.com", api = env("MILIMILI_OAUTH_GITHUB_API") ?? "https://api.github.com";
        out.github = { id: "github", clientId: env("MILIMILI_OAUTH_GITHUB_ID")!, authUrl: `${base}/login/oauth/authorize`, scope: "read:user user:email", async exchange(code, redirect) {
            const t = await providerJson(`${base}/login/oauth/access_token`, postForm({ client_id: this.clientId, client_secret: env("MILIMILI_OAUTH_GITHUB_SECRET")!, code, redirect_uri: redirect }), accessTokenSchema);
            const h = { authorization: `Bearer ${t.access_token}`, accept: "application/json", "user-agent": "milimili" };
            const me = await providerJson(`${api}/user`, { headers: h }, z.object({ id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }));
            const emails = await providerJson(`${api}/user/emails`, { headers: h }, z.array(z.object({ email: z.string(), primary: z.boolean(), verified: z.boolean() })));
            const primary = emails.find(e => e.primary && e.verified);
            const email = primary?.email ?? "";
            return { email, subject: String(me.id), verified: !!primary };
        } };
    }
    if (env("MILIMILI_OAUTH_GOOGLE_ID")) {
        const auth = env("MILIMILI_OAUTH_GOOGLE_AUTH") ?? "https://accounts.google.com/o/oauth2/v2/auth", tok = env("MILIMILI_OAUTH_GOOGLE_TOKEN") ?? "https://oauth2.googleapis.com/token", info = env("MILIMILI_OAUTH_GOOGLE_USERINFO") ?? "https://openidconnect.googleapis.com/v1/userinfo";
        out.google = { id: "google", clientId: env("MILIMILI_OAUTH_GOOGLE_ID")!, authUrl: auth, scope: "openid email", async exchange(code, redirect) {
            const t = await providerJson(tok, postForm({ client_id: this.clientId, client_secret: env("MILIMILI_OAUTH_GOOGLE_SECRET")!, code, redirect_uri: redirect, grant_type: "authorization_code" }), accessTokenSchema);
            const me = await providerJson(info, { headers: { authorization: `Bearer ${t.access_token}` } }, z.object({ sub: z.string(), email: z.string(), email_verified: z.boolean() }));
            return { email: me.email, subject: me.sub, verified: me.email_verified === true };
        } };
    }
    if (env("MILIMILI_OAUTH_APPLE_ID")) {
        out.apple = { id: "apple", clientId: env("MILIMILI_OAUTH_APPLE_ID")!, authUrl: `${appleIssuer}/auth/authorize`, scope: "name email", async exchange(code, redirect, state) {
            // Apple's client secret is an ES256 JWT signed with the team's private key.
            const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
            const iat = Math.floor(Date.now() / 1000);
            const head = b64({ alg: "ES256", kid: env("MILIMILI_OAUTH_APPLE_KEY_ID") }), pay = b64({ iss: env("MILIMILI_OAUTH_APPLE_TEAM_ID"), iat, exp: iat + 300, aud: appleIssuer, sub: this.clientId });
            const sig = sign("sha256", Buffer.from(`${head}.${pay}`), { key: createPrivateKey(env("MILIMILI_OAUTH_APPLE_PRIVATE_KEY")!), dsaEncoding: "ieee-p1363" }).toString("base64url");
            const t = await providerJson(`${appleIssuer}/auth/token`, postForm({ client_id: this.clientId, client_secret: `${head}.${pay}.${sig}`, code, redirect_uri: redirect, grant_type: "authorization_code" }), z.object({ id_token: z.string().min(1) }));
            const claims = await verifyIdToken(t.id_token, {
                issuer: appleIssuer, discoveredIssuer: appleIssuer, clientId: this.clientId,
                nonce: sha256(state), jwksUri: `${appleIssuer}/auth/keys`, clockToleranceSeconds: 0,
            });
            return { email: claims.email, subject: claims.sub, verified: claims.email_verified === true || claims.email_verified === "true" };
        } };
    }
    return out;
};

const redirectUri = (provider: string) => `${config.publicUrl}/auth/oauth/${provider}/callback`;

oauth.get("/providers", (c) => c.json(Object.keys(providers())));

oauth.get("/:provider/start", (c) => {
    const p = providers()[c.req.param("provider")];
    if (!p) throw new HttpError(404, "oauth provider not configured", "not_configured");
    const state = createLoginState(`oauth:${p.id}`);
    setCookie(c, "milimili_oauth_state", `${state}.${signState(state)}`, { httpOnly: true, sameSite: p.id === "apple" ? "None" : "Lax", secure: p.id === "apple" || config.production, path: "/", maxAge: 600 });
    const q = form({ client_id: p.clientId, redirect_uri: redirectUri(p.id), response_type: "code", scope: p.scope, state, ...(p.id === "apple" ? { response_mode: "form_post", nonce: sha256(state) } : {}) });
    return c.redirect(`${p.authUrl}?${q}`);
});

async function callback(c: any, code: string | undefined, state: string | undefined) {
    const p = providers()[c.req.param("provider")];
    if (!p) throw new HttpError(404, "oauth provider not configured", "not_configured");
    const [s, sig] = (getCookie(c, "milimili_oauth_state") ?? "").split(".");
    if (!code || !state || state !== s || !sig || !verifySig(s, sig)) throw new HttpError(400, "invalid oauth state", "bad_state");
    consumeLoginState(`oauth:${p.id}`, state);
    deleteCookie(c, "milimili_oauth_state", { path: "/" });
    const profile = profileSchema.safeParse(await p.exchange(code, redirectUri(p.id), state));
    if (!profile.success) throw new HttpError(403, "the provider did not return a verified profile", "unverified_email");
    const id = profile.data;
    assertNotSsoEnforced(id.email);
    const r = loginUser(id.email, { provider: p.id, subject: id.subject });
    setSessionCookie(c, r.token);
    return c.redirect(env("MILIMILI_WEB_URL") ?? "/studio");
}
oauth.get("/:provider/callback", (c) => callback(c, c.req.query("code"), c.req.query("state")));
oauth.post("/:provider/callback", async (c) => { const f = await c.req.parseBody(); return callback(c, f.code as string, f.state as string); }); // Apple form_post
