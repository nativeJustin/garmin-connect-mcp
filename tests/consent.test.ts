import {describe,it,expect,vi} from "vitest";
import {authHandler,type Env} from "../src/auth";
const base="https://mcp.example.test";
const nonce="a".repeat(64);
function setup(){
  const kv=new Map<string,string>();
  kv.set("flow:"+nonce,JSON.stringify({phase:"consent",request:{}}));
  const env={
    GITHUB_CLIENT_ID:"example",GITHUB_CLIENT_SECRET:"fake",GITHUB_OWNER_ID:"123",
    OAUTH_KV:{
      get:vi.fn(async(k:string)=>JSON.parse(kv.get(k)??"null")),
      put:vi.fn(async(k:string,v:string)=>{kv.set(k,v)}),
      delete:vi.fn(async(k:string)=>{kv.delete(k)})
    }
  } as unknown as Env;
  function post(origin:string|undefined,formNonce=nonce,cookieNonce=nonce,site?:string){
    const headers=new Headers({"Content-Type":"application/x-www-form-urlencoded"});
    if(cookieNonce)headers.set("Cookie","__Host-garmin-consent="+cookieNonce);
    if(origin!==undefined)headers.set("Origin",origin);
    if(site)headers.set("Sec-Fetch-Site",site);
    return authHandler.fetch(new Request(base+"/authorize",{method:"POST",headers,body:new URLSearchParams({nonce:formNonce})}),env);
  }
  return {post};
}
describe("consent navigation",()=>{
  for(const origin of [base,"null",undefined])it("accepts valid nonce with origin "+origin,async()=>{
    const {post}=setup();
    const response=await post(origin);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('href="https://github.com/login/oauth/authorize?');
    expect((await post(origin)).status).toBe(400);
  });
  it("blocks foreign origin and cross-site navigation",async()=>{
    const {post}=setup();
    expect((await post("https://evil.example")).status).toBe(403);
    expect((await post("null",nonce,nonce,"cross-site")).status).toBe(403);
  });
  it("blocks missing or mismatched nonce even with suppressed Origin",async()=>{
    const {post}=setup();
    expect((await post("null","b".repeat(64))).status).toBe(400);
    expect((await post(undefined,nonce,"")).status).toBe(400);
  });
});
