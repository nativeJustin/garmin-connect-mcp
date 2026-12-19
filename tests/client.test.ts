import {describe,it,expect,vi} from "vitest";
import {GarminClient} from "../src/garmin/client";
import {date,rangeDays,chunks,activities,redact} from "../src/tools/data";
import {isOwner} from "../src/auth";
const result=(data:unknown)=>Response.json(data);
describe("Garmin requests",()=>{
  it("exchanges the key once then reuses the bearer token",async()=>{
    const request=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("test-token")).mockImplementation(async()=>result({steps:5}));
    const client=new GarminClient("fake-private-key",request);
    await client.get("/usersummary-service/usersummary/daily",{calendarDate:"2026-12-19"});
    await client.get("/usersummary-service/usersummary/daily");
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[0][1]?.headers).toMatchObject({Authorization:"ApiKey fake-private-key"});
    expect(request.mock.calls[1][1]?.headers).toMatchObject({Authorization:"Bearer test-token"});
    expect(String(request.mock.calls[1][0])).toContain("calendarDate=2026-12-19");
    expect(request.mock.calls[1][1]?.redirect).toBe("manual");
  });
  it("renews once following a 401",async()=>{
    const request=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("first")).mockResolvedValueOnce(new Response(null,{status:401})).mockResolvedValueOnce(new Response("second")).mockResolvedValueOnce(result({ok:true}));
    expect(await new GarminClient("fake",request).get("/usersummary-service/usersummary/daily")).toEqual({ok:true});
    expect(request).toHaveBeenCalledTimes(4);
  });
  it("handles missing dates and refuses rate limit retries",async()=>{
    const request=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("test")).mockResolvedValueOnce(new Response(null,{status:204})).mockResolvedValueOnce(new Response(null,{status:429,headers:{"Retry-After":"30"}}));
    const client=new GarminClient("fake",request);
    expect(await client.get("/usersummary-service/usersummary/daily")).toBeNull();
    await expect(client.get("/usersummary-service/usersummary/daily")).rejects.toMatchObject({status:429,retryAfter:"30"});
    expect(request).toHaveBeenCalledTimes(3);
  });
  it("rejects path injection before fetching",async()=>{
    const request=vi.fn<typeof fetch>();
    await expect(new GarminClient("fake",request).get("//evil.example")).rejects.toMatchObject({status:400});
    expect(request).not.toHaveBeenCalled();
  });
  it("uses native fetch without binding it to the client instance",async()=>{
    const original=globalThis.fetch;
    const tracked=vi.fn(async function(this:unknown,input:RequestInfo|URL){
      expect(this===undefined || this===globalThis).toBe(true);
      return String(input).includes("personalapitoken-service")?new Response('"test-token"'):Response.json({steps:100});
    });
    vi.stubGlobal("fetch",tracked);
    try{expect(await new GarminClient("fake").get("/usersummary-service/usersummary/daily")).toEqual({steps:100});}
    finally{vi.stubGlobal("fetch",original);}
  });
  it("coalesces concurrent token requests",async()=>{
    const request=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("test")).mockImplementation(async()=>result({ok:true}));
    const client=new GarminClient("fake",request);
    await Promise.all([client.get("/usersummary-service/usersummary/daily"),client.get("/usersummary-service/usersummary/daily")]);
    expect(request).toHaveBeenCalledTimes(3);
  });
});
describe("Tool validation",()=>{
  it("rejects nonexistent dates and invalid ranges",()=>{
    expect(date.safeParse("2026-02-30").success).toBe(false);
    expect(()=>rangeDays("2026-12-20","2026-12-19")).toThrow();
    expect(()=>rangeDays("2026-01-01","2026-02-01",7)).toThrow();
  });
  it("splits inclusive range without overlapping days",async()=>{
    const get=vi.fn().mockResolvedValue([]);
    const client={get} as unknown as GarminClient;
    const output=await chunks(client,"2026-11-01","2026-12-01",(a,b)=>"/steps/"+a+"/"+b);
    expect(output).toHaveLength(2);
    expect(get.mock.calls[0][0]).toBe("/steps/2026-11-01/2026-11-28");
    expect(get.mock.calls[1][0]).toBe("/steps/2026-11-29/2026-12-01");
  });
  it("returns explicit pagination",async()=>{
    const get=vi.fn().mockResolvedValue([{activityId:1},{activityId:2}]);
    const client={get} as unknown as GarminClient;
    expect(await activities(client,"2026-12-01","2026-12-19","running",0,2)).toMatchObject({nextOffset:2});
  });
  it("redacts common identifiers and coordinates",()=>{
    expect(redact({userId:123,records:[{startLatitude:1,startLongitude:2,steps:5}]})).toEqual({records:[{steps:5}]});
  });
  it("permits only the explicitly configured immutable GitHub identity",()=>{
    expect(isOwner(123,"123")).toBe(true);
    expect(isOwner(124,"123")).toBe(false);
    expect(isOwner(123,"")).toBe(false);
  });
});
