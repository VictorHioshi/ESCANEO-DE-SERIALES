// Exact identity: preserve case, zeros and punctuation. No O/0 substitution.
export function validSerial(s:string):boolean{
 return /^[A-Za-z0-9][A-Za-z0-9._/-]{2,79}$/.test(s)&&!s.includes('//')
}
export function explicitSerials(text:string):string[]{
 const re=/(?:^|[\s;])(?:S\s*[/\\.-]\s*N\.?|SN|SERIAL(?:\s+(?:NUMBER|NO\.?|NUM(?:BER)?\.?))?|SER\.?|N(?:[°º]|RO\.?|[ÚU]MERO)\s*(?:DE\s*)?SERIE|SERIE)\s*(?::|#|\s)\s*([A-Za-z0-9][A-Za-z0-9._/-]{2,79})(?=$|[\s;,])/gi
 return Array.from(text.matchAll(re)).map(m=>m[1]).filter(s=>validSerial(s)&&!/^(NUMBER|SERIAL|SERIE|MODEL|REF|LOT|LOTE|DATE|MAC|IMEI)$/i.test(s))
}
export function gs1ExplicitSerial(value:string):string|null{
 // Parenthesized AI sequence only. An ordinary number starting 21 is not GS1 evidence.
 if(!/^\(01\)\d{14}\(/.test(value))return null
 const m=value.match(/\(21\)([^()\u001d]{1,20})(?=\(|$)/)
 return m&&validSerial(m[1])?m[1]:null
}
export function compareExact(physical:string[],document:string[]){
 const count=(v:string[])=>{const m=new Map<string,number>();for(const s of v)m.set(s,(m.get(s)||0)+1);return m}
 const a=count(physical),b=count(document)
 return {matches:Array.from(a.keys()).filter(x=>b.has(x)),missing:Array.from(b.keys()).filter(x=>!a.has(x)),extra:Array.from(a.keys()).filter(x=>!b.has(x)),duplicatePhysical:Array.from(a).filter(([,n])=>n>1).map(([s])=>s),duplicateDocument:Array.from(b).filter(([,n])=>n>1).map(([s])=>s),complete:physical.length>0&&physical.length===document.length&&a.size===physical.length&&b.size===document.length&&Array.from(a.keys()).every(x=>b.has(x))}
}
