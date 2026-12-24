import {object, type Json} from "../../sdk/index.ts";
import type {OpportunityProviderV1, Opportunity} from "../../sdk/services/gm.ts";
import type {WorldClockV1} from "../../sdk/services/world-clock.ts";
import {validateChoice, type DecisionV1} from "../../sdk/services/turn.ts";
import type {State} from "./index.ts";

export const stickers = new Map(Object.entries({
  yui_yahallo:"呀哈喽！", yui_happy:"太好啦", yui_shy:"害羞", yui_surprise:"惊讶",
  yukino_tea:"喝杯红茶", yukino_smile:"微笑", yukino_sigh:"叹气", yukino_serious:"认真"
}));
export const images = ["club","corridor","classroom"];
const bad = ():never => { throw Error("phone_social_invalid"); };
export function stickerLabel(text:string) {
  if (!/^\[sticker:/i.test(text.trim())) return null;
  const key = /^\[sticker:([a-z0-9_]+)\]$/.exec(text)?.[1];
  return key && stickers.get(key) || bad();
}
type Author = string|null;
type Note = {actor:Author; text:string; date:string; time:string};
export type Post = Note & {id:number; audience:string[]; image:string|null; likes:Author[]; comments:Note[]};
export type TimelineView = {timeline():Post[]};
type Job = {actor:string; post:number; day:number};
const contacts = (s:State) => s.threads.filter(t=>t.members.length===1).map(t=>t.members[0]);
const posts = (s:State) => s.posts ?? [];
const find = (s:State,id:unknown) => posts(s).find(p=>p.id===id) ?? bad();
function body(v:unknown,limit:number) {
  return typeof v==="string" && v.trim() && v.length<=limit ? v.trim() : bad();
}
const field = (maxLength:number) => [{name:"text",description:"Plain written text",maxLength}];
const skip = {id:"timeline.skip.v1",description:"Keep scrolling, do not publish or react.",fields:[]};
const publish = {id:"timeline.publish.v1",description:"Post a short update for the player. Only share your own public observations. Never disclose private conversations.",fields:field(500)};
const like = {id:"timeline.like.v1",description:"Like this post.",fields:[]};
const comment = {id:"timeline.comment.v1",description:"Comment briefly on this post. Respect the audience and do not disclose private information.",fields:field(200)};

export function socialRules(clock:WorldClockV1) {
  function write(s:State,actor:Author,input:Json) {
    const p = object(input), {date,time}=clock.view();
    if (p.kind==="publish") {
      const available=contacts(s);
      const audience = actor===null ? (p.audience===null ? available : p.audience) : [actor];
      if (!Array.isArray(audience) || new Set(audience).size!==audience.length ||
          audience.some(a=>typeof a!=="string" || !available.includes(a))) return bad();
      if (p.image!==null && (typeof p.image!=="string" || !images.includes(p.image))) return bad();
      const text = p.image && p.text==="" ? "" : body(p.text,500);
      return [{type:"phone.published",payload:{id:s.next,actor,text,date,time,audience,image:p.image} as Json}];
    }
    const post=find(s,p.post);
    if (actor!==null && !post.audience.includes(actor)) return bad();
    const shared={post:post.id,actor,date,time,audience:post.audience};
    if (p.kind==="comment") return [{type:"phone.commented",payload:{...shared,text:body(p.text,200)} as Json}];
    if (p.kind!=="like" || typeof p.liked!=="boolean" || post.likes.includes(actor)===p.liked) return bad();
    return [{type:"phone.liked",payload:{...shared,liked:p.liked} as Json}];
  }
  function reduce(s:Json,p:Json):Json {
    const prev=s as State, data=object(p);
    if ("id" in data) return {...prev,next:prev.next+1,posts:[...posts(prev),{...data,comments:[],likes:[]}]} as Json;
    return {...prev,posts:posts(prev).map(post=>{
      if (post.id!==data.post) return post;
      const {actor,date,time,text}=data as Note;
      if ("liked" in data) return {...post,likes:data.liked?[...post.likes,actor]:post.likes.filter(a=>a!==actor)};
      return {...post,comments:[...post.comments,{actor,date,time,text}]};
    })} as Json;
  }
  function settle(s:State,job:Job,candidate:Json) {
    const p=object(candidate), now=clock.view();
    if (!contacts(s).includes(job.actor) || Math.floor(now.second/86400)!==job.day) return bad();
    if (!job.post) {
      if (p.kind!=="publish" || posts(s).some(x=>x.actor===job.actor && x.date===now.date)) return bad();
      return write(s,job.actor,{kind:"publish",text:p.text,image:null});
    }
    if (p.kind!=="like" && p.kind!=="comment") return bad();
    return write(s,job.actor,{kind:p.kind,post:job.post,liked:true,text:p.text??""});
  }
  return {write,reduce,settle};
}

export function socialOpportunities(base:OpportunityProviderV1,read:()=>State,agent:DecisionV1):OpportunityProviderV1 {
  return {
    command:base.command,eventTypes:[...base.eventTypes,"phone.published","phone.commented"],
    collect(trigger) {
      const {event,now}=trigger, day=Math.floor(now/86400), end=(day+1)*86400;
      const jobs:Opportunity[]=[];
      const offer=(actor:string,post:number,id:string)=>jobs.push({id,scope:"background",opens:now,expires:end,
        priority:post?6:3,payload:{actor,post,day}});
      if (event.type==="phone.published" || event.type==="phone.commented") {
        const data=object(event.payload);
        if (data.actor!==null) return [];
        const post=find(read(),data.id??data.post);
        const viewers=event.type==="phone.published"?post.audience:post.actor?[post.actor]:[];
        viewers.forEach((actor,i)=>offer(actor,post.id,"react:"+event.sequence+":"+i));
        return jobs;
      }
      const normal=base.collect(trigger);
      if (event.type==="clock.advanced" && now%86400>=17*3600 && now%86400<21*3600) {
        read().threads.filter(t=>t.members.length===1).forEach(t=>offer(t.members[0],0,"feed:"+day+":"+t.id));
      }
      return [...normal,...jobs].slice(0,32);
    },
    async decide(op,signal) {
      if (!("post" in object(op.payload))) return base.decide(op,signal);
      const {actor,post,day}=op.payload as Job;
      const current=post?find(read(),post):null;
      if (current && !current.audience.includes(actor)) return {kind:"decline"};
      const choices=current?[comment,...(current.actor===actor || current.likes.includes(actor)?[]:[like]),skip]:[publish,skip];
      const excerpt=current?{own:current.actor===actor,author:current.actor??"玩家",text:current.text,image:current.image,
        comments:current.comments.slice(-3).map(c=>[c.actor??"玩家",c.text])}:{day,prompt:"傍晚，可以向玩家分享日常，也可以不发。"};
      // Trim complete fields rather than truncating JSON with control characters.
      if ("comments" in excerpt && excerpt.comments) {
        while (excerpt.comments.length && JSON.stringify(excerpt).length>3900) excerpt.comments.shift();
      }
      const result=validateChoice(await agent.decide({self:{id:actor,profile:""},scene:{location:"手机动态",visibleCharacterIds:[actor]},
        playerText:JSON.stringify(excerpt),recentPublicDialogue:[]},choices,signal),choices);
      if (result.capability===skip.id) return {kind:"decline"};
      if (result.capability===like.id) return {kind:"complete",candidate:{kind:"like"} as Json};
      return {kind:"complete",candidate:{kind:post?"comment":"publish",text:result.args.text} as Json};
    },
  };
}
