import {expect,it,vi} from "vitest";
import {createMcpHandler} from "@modelcontextprotocol/server";
import {createServer} from "../src/tools";
import {GarminClient} from "../src/garmin/client";
it("discovers 13 read-only tools and invokes a Garmin tool with JSON-RPC",async()=>{
  const request=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("test-mcp-token")).mockImplementation(async()=>Response.json({steps:1234,userId:555}));
  const client=new GarminClient("fake",request);
  const server=createMcpHandler(()=>createServer(client));
  async function rpc(method:string,params:unknown){
    const response=await server.fetch(new Request("https://example.test/mcp",{
      method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream","MCP-Protocol-Version":"2025-06-18"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})
    }));
    expect(response.ok).toBe(true);
    const body=await response.text();
    if(response.headers.get("Content-Type")?.includes("text/event-stream"))return JSON.parse(body.split("\n").find(line=>line.startsWith("data: "))!.slice(6));
    return JSON.parse(body);
  }
  const discovered=await rpc("tools/list",{});
  expect(discovered.result.tools).toHaveLength(13);
  expect(discovered.result.tools.every((t:{annotations:{readOnlyHint:boolean}})=>t.annotations.readOnlyHint)).toBe(true);
  const called=await rpc("tools/call",{name:"get_daily_summary",arguments:{date:"2026-12-19"}});
  expect(JSON.parse(called.result.content[0].text).data).toEqual({steps:1234});
  expect(request).toHaveBeenCalledTimes(2);
});
