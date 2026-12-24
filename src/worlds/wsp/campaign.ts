import {createHash,randomUUID} from "node:crypto";
import {mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync,statSync} from "node:fs";
import {join} from "node:path";
import {DraftError} from "../../adapters/opening-draft.ts";
import {describe,load} from "./store.ts";
import {openSession} from "./session.ts";
import type {Draft} from "./growth.ts";

type RecordFile={id:string;name:string;draft:Draft};
function mounted(db:string,dir:string,record:RecordFile){
  const {draft,id}=record;
  const pack=load(db,draft.world,draft.version);
  if(describe(pack).digest!==draft.digest) throw new DraftError("opening_package_changed");
  const file=join(dir,"world.sqlite");
  const key=createHash("sha256").update(JSON.stringify(record)).digest("hex").slice(0,40);
  return {id,pack,preset:draft.start.preset as string,open:()=>openSession(pack,draft.start.preset,file,{draft,key,file})};
}
export async function createCampaign(db:string,root:string,draft:Draft,name:string){
  if(typeof name!=="string"||!name.trim()||name.length>24||/[\x00-\x1f\x7f]/.test(name))
    throw new DraftError("opening_name_invalid");
  const id=randomUUID(),record={id,name:name.trim(),draft};
  mkdirSync(root,{recursive:true});
  const dir=mkdtempSync(join(root,".preparing-"));
  try{
    const s=await mounted(db,dir,record).open();
    try{
      const check=(m:{errors:unknown[]})=>{if(m.errors.length) throw Error("opening_maintenance_failed");};
      check((await s.game.opening!.confirm({name:record.name})).maintenance);
      if(draft.relationships.some(r=>r.shared)){
        s.game.host.execute({type:"origins.seed",id:"campaign:shared",payload:null});
        check(await s.game.catchUp());
      }
      for(const r of draft.relationships) if(r.contact){
        const actor=draft.start.actors.find(a=>a.id===r.actor)!;
        check((await s.game.phone!.addContact(actor.name)).maintenance);
      }
    }finally{await s.game.close();}
    writeFileSync(join(dir,"player.json"),JSON.stringify(record),{flag:"wx",mode:0o600});
    renameSync(dir,join(root,id));
    return id;
  }catch(e){
    rmSync(dir,{recursive:true,force:true});
    throw e;
  }
}
export function resumeCampaign(db:string,root:string,id:string){
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw Error("campaign_id_invalid");
  const dir=join(root,id);
  if(!statSync(join(dir,"world.sqlite")).size) throw Error("campaign_save_missing");
  const record=JSON.parse(readFileSync(join(dir,"player.json"),"utf8")) as RecordFile;
  if(record.id!==id) throw Error("campaign_id_mismatch");
  return {...mounted(db,dir,record),record};
}

/** Single-use server-owned previews. A request cannot replace a GM proposal with arbitrary grants. */
export function campaignTickets(db:string,root:string){
  const pending=new Map<string,{draft:Draft;until:number}>();
  return {
    offer(draft:Draft){
      for(const [id,item] of pending) if(item.until<=Date.now()) pending.delete(id);
      if(pending.size>=64) pending.delete(pending.keys().next().value!);
      const ticket=randomUUID();
      pending.set(ticket,{draft:structuredClone(draft),until:Date.now()+15*60000});
      return ticket;
    },
    async confirm(body:Record<string,unknown>){
      const {ticket,name}=body;
      if(typeof ticket!=="string"||typeof name!=="string"||Object.keys(body).length!==2)
        throw new DraftError("opening_confirmation_invalid");
      const item=pending.get(ticket);
      pending.delete(ticket);
      if(!item||item.until<=Date.now()) throw new DraftError("opening_ticket_invalid");
      return createCampaign(db,root,item.draft,name);
    }
  };
}
