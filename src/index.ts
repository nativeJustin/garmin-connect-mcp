import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { authHandler, type Env } from "./auth";
import { getGarminClient } from "./garmin/client";
import { createServer } from "./tools";
export default {
  async fetch(request:Request,env:Env,ctx:ExecutionContext):Promise<Response>{
    if(new URL(request.url).pathname==="/health")return Response.json({status:"ok"},{headers:{"Cache-Control":"no-store"}});
    if(!env.MCP_RESOURCE || !env.OAUTH_KV || !env.GARMIN_API_KEY || !env.GITHUB_OWNER_ID || !env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return new Response("Server setup incomplete.",{status:503});
    const resource=new URL(env.MCP_RESOURCE);
    if(resource.protocol!=="https:" || resource.pathname!=="/mcp" || resource.search || resource.hash || new URL(request.url).origin!==resource.origin)return new Response("Invalid server configuration or origin.",{status:400});
    const provider=new OAuthProvider<Env>({
      apiRoute:"/mcp",authorizeEndpoint:"/authorize",tokenEndpoint:"/oauth/token",clientRegistrationEndpoint:"/oauth/register",
      resourceMetadata:{resource:resource.href,authorization_servers:[resource.origin]},
      scopesSupported:["garmin:read","offline_access"],requiredScopes:["garmin:read"],accessTokenTTL:3600,refreshTokenTTL:60*60*24*365,refreshTokenIdleTTL:60*60*24*90,clientRegistrationTTL:60*60*24*365,
      apiHandler:{async fetch(req,bindings,context){
        if(new URL(req.url).pathname!=="/mcp")return new Response("Not found.",{status:404});
        const props=(context as ExecutionContext & {props?:{ownerId?:string}}).props;
        if(!props?.ownerId || props.ownerId!==bindings.GITHUB_OWNER_ID)return new Response("Forbidden",{status:403});
        const handler=createMcpHandler(()=>createServer(getGarminClient(bindings.GARMIN_API_KEY)),{route:"/mcp",corsOptions:false});
        return handler(req,bindings,context);
      }},
      defaultHandler:authHandler
    });
    return provider.fetch(request,env,ctx);
  }
};
