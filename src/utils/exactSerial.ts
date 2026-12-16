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

// Document OCR: exact whole-token comparison, with line context. Never silently
// certify the document from the intersection alone: unknown rows need review.
export function documentEvidence(text:string,physical:string[]){
 const expected=new Set(physical.filter(validSerial));
 const occurrences=new Map<string,number>(),candidates:{line:number;text:string;serial:string}[]=[];
 const lines=text.split(/\r?\n/);
 for(let i=0;i<lines.length;i++){
  const line=lines[i];
  // Preserve punctuation inside tokens, never use a substring of another code.
  const tokens=line.match(/[A-Za-z0-9][A-Za-z0-9._/-]*/g)||[];
  for(const serial of tokens){
   if(!expected.has(serial))continue;
   occurrences.set(serial,(occurrences.get(serial)||0)+1);
   candidates.push({line:i+1,text:line,serial});
  }
 }
 return {matches:Array.from(occurrences.keys()),missing:Array.from(expected).filter(s=>!occurrences.has(s)),repeated:Array.from(occurrences).filter(([,n])=>n>1).map(([s])=>s),candidates};
}

// A label-only line can refer to one immediately adjacent value beneath it.
// If several plausible values are present, do not guess.
type LabelLine={text:string;box:{x0:number;y0:number;x1:number;y1:number}};
const labelOnly=/^(?:S\s*[/\\.-]\s*N\.?|SN|SERIAL(?:\s+(?:NUMBER|NO\.?|NUM(?:BER)?\.?))?|N(?:[°º]|RO\.?|[ÚU]MERO)\s*(?:DE\s*)?SERIE|SERIE)\s*[:#]?\s*$/i;
const nonSerial=/^(?:REF|LOT|LOTE|MODEL|MODELO|MAC|IMEI|GTIN|EAN|UPC|EXP|DATE|P\/N|PN|PART|FCC|CE|NUMBER|SERIE|SERIAL)$/i;
export function extractLabelValues(lines:LabelLine[]):string[]{
 const values=new Set(lines.flatMap(l=>explicitSerials(l.text)));
 for(const label of lines){
  if(!labelOnly.test(label.text.trim()))continue;
  const h=Math.max(1,label.box.y1-label.box.y0);
  const nearby=lines.filter(l=>{
   if(l===label)return false;
   const gap=l.box.y0-label.box.y1;
   const overlap=Math.min(l.box.x1,label.box.x1)-Math.max(l.box.x0,label.box.x0);
   return gap>=-0.2*h&&gap<=1.6*h&&(overlap>0||Math.abs(l.box.x0-label.box.x0)<=h);
  });
  if(nearby.length!==1)continue;
  const value=nearby[0].text.trim();
  if(validSerial(value)&&!nonSerial.test(value))values.add(value);
 }
 return Array.from(values);
}
