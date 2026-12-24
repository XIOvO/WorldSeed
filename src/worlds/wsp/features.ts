// Local character-pair features. Keep the existing diary encoding space unchanged.
export function pairs(text:string){
  const chars=Array.from(text.normalize("NFKC").toLowerCase().replace(/\s/g,""));
  const v=Array<number>(512).fill(0);
  if(chars.length<2)v[0]=1;
  for(let i=1;i<chars.length;i++)v[(chars[i-1].codePointAt(0)!*131+chars[i].codePointAt(0)!)%512]++;
  return v;
}
