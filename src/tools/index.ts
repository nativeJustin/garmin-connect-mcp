import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { GarminClient, GarminError } from "../garmin/client";
import { date, rangeDays, chunks, activities, redact } from "./data";
const range={startDate:date.describe("Inclusive local date YYYY-MM-DD"),endDate:date.describe("Inclusive local date YYYY-MM-DD")};
const single={date:date.describe("Local date YYYY-MM-DD")};
const annotations={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true};
export function createServer(client:GarminClient) {
  const server=new McpServer({name:"garmin-connect-mcp", version:"0.1.0"});
  function tool<S extends Record<string,z.ZodType>>(name:string,description:string,inputSchema:S,fn:(x:z.infer<z.ZodObject<S>>)=>Promise<unknown>) {
    server.registerTool(name,{description,inputSchema:z.object(inputSchema),annotations},async (args:unknown)=>{
      try {
        const data=redact(await fn(args as z.infer<z.ZodObject<S>>));
        const text=JSON.stringify({source:"Garmin Connect Personal API",data});
        if(text.length>180000) throw new Error("Response is too large. Request a smaller date range or page.");
        return {content:[{type:"text" as const,text}]};
      } catch(e) {
        const message=e instanceof GarminError? e.message+(e.retryAfter ? " Retry-After: "+e.retryAfter:"") : e instanceof z.ZodError ? "Invalid tool input." : e instanceof Error && /^(Date range|Response is too large|Unexpected Garmin)/.test(e.message) ? e.message : "Garmin request failed. Try again later.";
        return {isError:true,content:[{type:"text" as const,text:message}]};
      }
    });
  }
  tool("get_daily_summary","Daily Garmin wellness metrics such as steps, calories, resting heart rate and stress, when present.",single,({date})=>client.get("/usersummary-service/usersummary/daily",{calendarDate:date}));
  tool("get_activities","Paginated Garmin recorded activities; distance is generally metres and duration seconds. Use nextOffset for additional pages.",{...range,activityType:z.string().max(60).optional(),offset:z.number().int().min(0).default(0),limit:z.number().int().min(1).max(50).default(25)},({startDate,endDate,activityType,offset,limit})=>activities(client,startDate,endDate,activityType,offset,limit));
  tool("get_activity_details","Details of a recorded Garmin activity by its ID.",{activityId:z.string().regex(/^\d{1,20}$/)},({activityId})=>client.get("/activity-service/activity/"+activityId));
  tool("get_sleep","Sleep summaries for an inclusive date range. Duration fields are generally seconds.",range,({startDate,endDate})=>chunks(client,startDate,endDate,()=>"/sleep-service/sleep/dailySleepSummariesByDate",(a,b)=>({startDate:a,endDate:b})));
  tool("get_hrv","Daily heart rate variability summaries; HRV is generally milliseconds.",range,({startDate,endDate})=>chunks(client,startDate,endDate,(a,b)=>"/hrv-service/hrv/daily/"+a+"/"+b));
  tool("get_heart_rate","Heart rate data including daily readings, where available.",single,({date})=>client.get("/wellness-service/wellness/dailyHeartRate",{date}));
  tool("get_heart_rate_zones","Configured heart rate zones for each sport.",{},()=>client.get("/biometric-service/heartRateZones/v2",{generateDefaults:false}));
  tool("get_body_battery","Body Battery daily reports, including charge and drain.",range,({startDate,endDate})=>chunks(client,startDate,endDate,()=>"/wellness-service/wellness/bodyBattery/reports/daily",(a,b)=>({startDate:a,endDate:b})));
  tool("get_stress","Daily stress summary data.",range,({startDate,endDate})=>chunks(client,startDate,endDate,(a,b)=>"/usersummary-service/stats/stress/daily/"+a+"/"+b));
  tool("get_vo2_max","Recorded VO2 max estimates for running and cycling where available; dates without new estimates can be absent.",range,({startDate,endDate})=>chunks(client,startDate,endDate,(a,b)=>"/metrics-service/metrics/maxmet/daily/"+a+"/"+b,()=>({}),90));
  tool("get_body_composition","Recorded weight, body fat and other scale measurements when available. Preserve Garmin native units.",range,({startDate,endDate})=>chunks(client,startDate,endDate,(a,b)=>"/weight-service/weight/all/"+a+"/"+b,()=>({}),180));
  tool("get_steps","Daily steps and step goals.",range,({startDate,endDate})=>chunks(client,startDate,endDate,(a,b)=>"/usersummary-service/stats/steps/daily/"+a+"/"+b));
  tool("get_weekly_summary","Seven days or fewer of daily wellness, sleep, HRV and activity data for reviewing training and recovery.",range,async({startDate,endDate})=>{
    rangeDays(startDate,endDate,7);
    const [wellness,sleep,hrv,workouts]=await Promise.all([
      client.get("/usersummary-service/v2/dailysummaries",{startDate,endDate}),
      client.get("/sleep-service/sleep/dailySleepSummariesByDate",{startDate,endDate}),
      client.get("/hrv-service/hrv/daily/"+startDate+"/"+endDate),
      activities(client,startDate,endDate,undefined,0,50)
    ]);
    return {startDate,endDate,wellness,sleep,hrv,workouts};
  });
  return server;
}
