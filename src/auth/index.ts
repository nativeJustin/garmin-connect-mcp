import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
export interface Env {
  GARMIN_API_KEY: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GITHUB_OWNER_ID: string;
  MCP_RESOURCE: string;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
}
const cookieName="__Host-garmin-consent";
const headers = {"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"} as const;
const escape = (v:string)=>v.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
function cookie(value:string, age=600) {return cookieName+"="+value+"; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age="+age;}
function getCookie(req:Request){return req.headers.get("Cookie")?.split(";").map(v=>v.trim()).find(v=>v.startsWith(cookieName+"="))?.slice(cookieName.length+1);}
function plain(message:string,status:number){return new Response(message,{status,headers});}
function redirect(url:string, value:string,age=600){return new Response(null,{status:302,headers:{...headers,Location:url,"Set-Cookie":cookie(value,age)}});}
function random(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,"0")).join("");}
type State = {phase:"consent"|"github"; request:AuthRequest};
async function state(env:Env, nonce:string|undefined):Promise<State|null>{
  if(!nonce || !/^[a-f0-9]{64}$/.test(nonce))return null;
  return env.OAUTH_KV.get<State>("flow:"+nonce,"json");
}
export function isOwner(id:unknown,owner:string){return /^[1-9][0-9]*$/.test(owner) && typeof id==="number" && String(id)===owner;}
export const authHandler = {
  async fetch(req:Request,env:Env):Promise<Response>{
    const url=new URL(req.url);
    if(url.pathname==="/health" && req.method==="GET") return Response.json({status:"ok"},{headers});
    if(!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !/^[1-9][0-9]*$/.test(env.GITHUB_OWNER_ID))return plain("Authorization not configured.",503);
    let stage="request";
    try{
      if(url.pathname==="/authorize" && req.method==="GET"){
        stage="client-validation";
        const parsed=await env.OAUTH_PROVIDER.parseAuthRequest(req);
        if(!parsed.codeChallenge || parsed.codeChallengeMethod!=="S256")return plain("PKCE S256 required.",400);
        if(parsed.scope.some(s=>s!=="garmin:read" && s!=="offline_access"))return plain("Unsupported scope.",400);
        const client=await env.OAUTH_PROVIDER.lookupClient(parsed.clientId);
        if(!client)return plain("Unknown OAuth client.",400);
        const nonce=random();
        await env.OAUTH_KV.put("flow:"+nonce,JSON.stringify({phase:"consent",request:parsed}),{expirationTtl:600});
        const clientName=escape(client.clientName || parsed.clientId);
        const redirectHost=escape(new URL(parsed.redirectUri).hostname);
        return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Authorize Garmin MCP</title><style>body{font:16px system-ui;max-width:520px;margin:60px auto;padding:24px;color:#18202a}button{padding:12px 20px;background:#14293e;color:white;border:0;border-radius:8px;font:inherit}small{color:#555}</style><h1>Garmin Connect MCP</h1><p><strong>${clientName}</strong> requests read-only access to your personal Garmin activity and wellness data.</p><p>Redirect destination: <strong>${redirectHost}</strong></p><p>Access includes sleep, heart rate, workouts and scale measurements. Only continue if you initiated this connection.</p><form method="post" action="/authorize"><input type="hidden" name="nonce" value="${nonce}"><button type="submit">Continue with GitHub</button></form><p><small>Close this page to deny access.</small></p></html>`,{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Referrer-Policy":"same-origin","Set-Cookie":cookie(nonce)}});
      }
      if(url.pathname==="/authorize" && req.method==="POST"){
        // Browsers may suppress Origin (or send "null") on navigational form POSTs.
        // In that case the one-time, server-stored nonce must still match both
        // the host-only HttpOnly cookie and the submitted form value below.
        const origin=req.headers.get("Origin");
        if(origin && origin!=="null" && origin!==url.origin)return plain("Invalid origin.",403);
        if(req.headers.get("Sec-Fetch-Site")==="cross-site")return plain("Invalid origin.",403);
        stage="consent";
        const form=await req.formData(),nonce=getCookie(req);
        const saved=await state(env,nonce);
        if(!saved || saved.phase!=="consent" || form.get("nonce")!==nonce)return plain("Consent expired or invalid.",400);
        await env.OAUTH_KV.delete("flow:"+nonce);
        const next=random();
        await env.OAUTH_KV.put("flow:"+next,JSON.stringify({phase:"github",request:saved.request}),{expirationTtl:600});
        const github=new URL("https://github.com/login/oauth/authorize");
        github.search=new URLSearchParams({client_id:env.GITHUB_CLIENT_ID,redirect_uri:url.origin+"/callback",scope:"read:user",state:next}).toString();
        // End the form submission before navigating to GitHub. Browsers can
        // block cross-origin redirect chains under the consent page's CSP.
        // The continuation link has a fixed GitHub origin; state remains in
        // the HttpOnly cookie and KV, not in an externally supplied URL.
        const target=escape(github.href);
        return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Continue to GitHub</title><meta http-equiv="refresh" content="0;url=${target}"><h1>Continue to GitHub</h1><p><a href="${target}" rel="noreferrer">Open GitHub authorization</a> if you are not redirected automatically.</p></html>`,{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Set-Cookie":cookie(next)}});
      }
      if(url.pathname==="/callback" && req.method==="GET"){
        stage="callback-state";
        const nonce=getCookie(req),saved=await state(env,nonce),code=url.searchParams.get("code");
        if(!nonce || !saved || saved.phase!=="github" || url.searchParams.get("state")!==nonce || !code)return plain("Authorization expired or invalid.",400);
        await env.OAUTH_KV.delete("flow:"+nonce);
        stage="github-token-fetch";
        const token=await fetch("https://github.com/login/oauth/access_token",{
          method:"POST",
          headers:{Accept:"application/json","Content-Type":"application/x-www-form-urlencoded","User-Agent":"garmin-connect-mcp"},
          body:new URLSearchParams({client_id:env.GITHUB_CLIENT_ID.trim(),client_secret:env.GITHUB_CLIENT_SECRET.trim(),code,redirect_uri:url.origin+"/callback"}).toString(),
          redirect:"manual",signal:AbortSignal.timeout(30000)
        });
        if(!token.ok)return plain("GitHub token exchange failed (HTTP "+token.status+"). Restart the connection.",403);
        stage="github-token-response";
        const body=(await token.text()).trim();
        let tokenData:{access_token?:string;error?:string};
        try{tokenData=JSON.parse(body);}catch{
          const params=new URLSearchParams(body);
          tokenData={access_token:params.get("access_token")??undefined,error:params.get("error")??undefined};
        }
        if(!tokenData || typeof tokenData.access_token!=="string" || !tokenData.access_token || /\s/.test(tokenData.access_token)){
          const recognized=["incorrect_client_credentials","bad_verification_code","redirect_uri_mismatch","unverified_user_email"];
          const reason=tokenData?.error && recognized.includes(tokenData.error) ? " ("+tokenData.error+")" : "";
          return plain("GitHub rejected the token exchange"+reason+". Restart the connection.",403);
        }
        stage="github-profile";
        const profile=await fetch("https://api.github.com/user",{headers:{Authorization:"Bearer "+tokenData.access_token,Accept:"application/vnd.github+json","User-Agent":"garmin-connect-mcp"},redirect:"manual",signal:AbortSignal.timeout(30000)});
        if(!profile.ok)return plain("GitHub profile lookup failed (HTTP "+profile.status+"). Restart the connection.",403);
        const person=await profile.json() as {id?:number};
        if(!isOwner(person.id,env.GITHUB_OWNER_ID))return plain("This Garmin integration is restricted to its owner.",403);
        stage="mcp-grant";
        const {redirectTo}=await env.OAUTH_PROVIDER.completeAuthorization({request:saved.request,userId:String(person.id),metadata:{label:"Garmin read-only"},scope:[...new Set(["garmin:read",...saved.request.scope])],props:{ownerId:String(person.id)}});
        return redirect(redirectTo,"",0);
      }
      return plain("Not found.",404);
    }catch(error){
      const names=["TypeError","TimeoutError","AbortError","SyntaxError","NetworkError","NotSupportedError"];
      const name=error instanceof Error && names.includes(error.name) ? error.name : "Error";
      return plain("Authorization could not be completed (stage: "+stage+"; "+name+"). Restart the connection.",400);
    }
  }
};
