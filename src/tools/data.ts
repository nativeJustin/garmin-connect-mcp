import { z } from "zod";
import { GarminClient } from "../garmin/client";
export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => {
  const d = new Date(v + "T00:00:00Z");
  return Number.isFinite(d.valueOf()) && d.toISOString().slice(0,10) === v;
}, "Use a valid YYYY-MM-DD date");
export function rangeDays(start: string, end: string, max=366) {
  const a = date.parse(start), b = date.parse(end);
  const days = (Date.parse(b) - Date.parse(a)) / 86400000 + 1;
  if (days < 1 || days > max) throw new Error("Date range must be 1–" + max + " inclusive days.");
  return days;
}
const datePlus = (d: string,n: number) => new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
export async function chunks(client: GarminClient,start:string,end:string,path:(a:string,b:string)=>string, query:(a:string,b:string)=>Record<string,string> = ()=>({}), chunk=28) {
  const days = rangeDays(start,end,366);
  const responses: unknown[] = [];
  for(let i=0;i<days;i+=chunk) {
    const a=datePlus(start,i),b=datePlus(start,Math.min(i+chunk,days)-1);
    const data=await client.get(path(a,b),query(a,b));
    responses.push({startDate:a,endDate:b,data});
  }
  return responses;
}
const PRIVATE_KEYS = /^(?:startLatitude|startLongitude|endLatitude|endLongitude|latitude|longitude|locationName|displayName|userProfile(?:Id|Pk)|userId|uuid|deviceId|email|profileImageUrl|polyline)$/i;
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([k])=>!PRIVATE_KEYS.test(k)).map(([k,v])=>[k,redact(v)]));
  return value;
}
export async function activities(client:GarminClient,start:string,end:string,activityType?:string,offset=0,limit=25) {
  rangeDays(start,end);
  const data=await client.get("/activitylist-service/activities/search/activities",{start:offset,limit,startDate:start,endDate:end,activityType});
  if(data !== null && !Array.isArray(data)) throw new Error("Unexpected Garmin activity response.");
  const items=(data ?? []) as unknown[];
  return {items,nextOffset:items.length===limit?offset+items.length:null};
}
