export type StickerItem = {id:string; label:string; tags:string[]; actors:string[]|null; active:boolean; favorite:boolean};
export type Catalog = ()=>readonly StickerItem[];
export const allowed=(item:StickerItem,actor:string|null)=>item.active && (actor===null||item.actors===null||item.actors.includes(actor));

/** Bound the list separately from the actual chat history. Never include image bytes or paths. */
export function shortlist(catalog:Catalog,actor:string,query:string){
  const q=query.toLowerCase();
  return catalog().filter(x=>allowed(x,actor)).map(x=>({
    id:x.id,label:x.label,tags:x.tags,
    score:[x.label,...x.tags].reduce((n,term)=>n+(q.includes(term.toLowerCase())?term.length:0),0)
  })).sort((a,b)=>b.score-a.score).slice(0,16)
    .map(({id,label,tags})=>({id,label,tags:tags.slice(0,6)}));
}
