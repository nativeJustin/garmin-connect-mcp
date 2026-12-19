import {expect,it,vi,afterEach} from "vitest";
vi.mock("cloudflare:workers",()=>({WorkerEntrypoint:class {}}));
import {OAuthProvider} from "@cloudflare/workers-oauth-provider";
import {authHandler,type Env} from "../src/auth";
const base="https://mcp.example.test";
const redirectUri="https://client.example.test/callback";
const verifier="v".repeat(64);
function fixture(){
  const records=new Map<string,{value:string,metadata:unknown}>();
  const kv={
    put:async(key:string,value:string,opts?:{metadata:unknown})=>{records.set(key,{value,metadata:opts?.metadata})},
    get:async(key:string,opts?:string|{type?:string})=>{
      const value=records.get(key)?.value;
      return value==null?null:(opts==="json"||typeof opts==="object"&&opts.type==="json")?JSON.parse(value):value;
    },
    delete:async(key:string)=>{records.delete(key)},
    list:async(opts:{prefix?:string}={})=>({keys:[...records].filter(([name])=>name.startsWith(opts.prefix??"")).map(([name,v])=>({name,metadata:v.metadata})),list_complete:true}),
  };
  const env={GITHUB_CLIENT_ID:"example",GITHUB_CLIENT_SECRET:"fake",GITHUB_OWNER_ID:"123",GARMIN_API_KEY:"fake",MCP_RESOURCE:base+"/mcp",OAUTH_KV:kv} as unknown as Env;
  const ctx={waitUntil:()=>{},passThroughOnException:()=>{}} as unknown as ExecutionContext;
  const provider=new OAuthProvider<Env>({
    apiRoute:"/mcp",authorizeEndpoint:"/authorize",tokenEndpoint:"/oauth/token",clientRegistrationEndpoint:"/oauth/register",
    resourceMetadata:{resource:base+"/mcp",authorization_servers:[base]},
    scopesSupported:["garmin:read","offline_access"],requiredScopes:["garmin:read"],
    apiHandler:{async fetch(_req,_env,context){return Response.json((context as ExecutionContext & {props?:unknown}).props)}},
    defaultHandler:authHandler
  });
  const request=(path:string,init?:RequestInit)=>provider.fetch(new Request(base+path,init),env,ctx);
  return {request};
}
afterEach(()=>vi.unstubAllGlobals());
it("completes dynamic registration, GitHub callback and PKCE token exchange",async()=>{
  const {request}=fixture();
  const registration=await request("/oauth/register",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({client_name:"Test Client",redirect_uris:[redirectUri],token_endpoint_auth_method:"none",grant_types:["authorization_code","refresh_token"],response_types:["code"]})});
  expect(registration.status).toBe(201);
  const client=await registration.json() as {client_id:string};
  const challenge=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier))).toString("base64url");
  const consent=await request("/authorize?"+new URLSearchParams({client_id:client.client_id,redirect_uri:redirectUri,response_type:"code",code_challenge:challenge,code_challenge_method:"S256",scope:"garmin:read offline_access",state:"test-state",resource:base+"/mcp"}));
  expect(consent.status).toBe(200);
  const cookie=consent.headers.get("Set-Cookie")!.split(";")[0];
  const nonce=cookie.split("=")[1];
  const start=await request("/authorize",{method:"POST",headers:{Cookie:cookie,Origin:base,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({nonce})});
  expect(start.status).toBe(200);
  const github=new URL((await start.text()).match(/href="([^"]+)"/)![1].replaceAll("&amp;","&"));
  const secondCookie=start.headers.get("Set-Cookie")!.split(";")[0];
  vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo|URL)=>{
    if(String(input)==="https://github.com/login/oauth/access_token")return Response.json({access_token:"fake-github-access-token"});
    if(String(input)==="https://api.github.com/user")return Response.json({id:123});
    throw new Error("Unexpected upstream");
  }));
  const callback=await request("/callback?"+new URLSearchParams({code:"fake-github-code",state:github.searchParams.get("state")!}),{headers:{Cookie:secondCookie}});
  if(callback.status!==302)throw new Error(await callback.text());
  const destination=new URL(callback.headers.get("Location")!);
  expect(destination.origin).toBe("https://client.example.test");
  expect(destination.searchParams.get("state")).toBe("test-state");
  const token=await request("/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"authorization_code",client_id:client.client_id,code:destination.searchParams.get("code")!,code_verifier:verifier,redirect_uri:redirectUri,resource:base+"/mcp"})});
  if(!token.ok)throw new Error(await token.text());
  const result=await token.json() as {access_token:string,refresh_token:string};
  expect(result.access_token).toBeTruthy();
  expect(result.refresh_token).toBeTruthy();
  const api=await request("/mcp",{headers:{Authorization:"Bearer "+result.access_token}});
  expect(api.status).toBe(200);
  expect(await api.json()).toEqual({ownerId:"123"});
});
