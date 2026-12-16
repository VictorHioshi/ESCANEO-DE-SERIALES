"use client";
import {useMemo,useRef,useState} from "react";
import {exportReceipt} from "@/utils/receiptExport";
import type {ProductSession} from "@/utils/productSessions";
import type {DocumentDraft} from "@/types/scanner";
import {compareExact,documentEvidence,explicitSerials,validSerial} from "@/utils/exactSerial";
import {ocrRegion} from "@/lib/vision";
const parse=(s:string)=>s.split(/[\r\n\t,;]+/).map(x=>x.trim()).filter(Boolean);
export default function DocumentSerialReview({scans,draft,onDraft,onBusy,session}:{session:ProductSession;scans:string[];draft:DocumentDraft;onDraft:(patch:Partial<DocumentDraft>)=>void;onBusy:(v:boolean)=>void}){
 const {physical,document,recognized,expected}=draft;
 const setPhysical=(physical:string)=>onDraft({physical}),setDocument=(document:string)=>onDraft({document}),setRecognized=(recognized:string)=>onDraft({recognized}),setExpected=(expected:string)=>onDraft({expected});
 const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const lock=useRef(false);
 const a=useMemo(()=>parse(physical),[physical]),b=useMemo(()=>parse(document),[document]);
 const result=useMemo(()=>compareExact(a,b),[a,b]);
 const evidence=useMemo(()=>documentEvidence(recognized,a),[recognized,a]);
 const invalid=[...a,...b].filter(s=>!validSerial(s));
 const count=Number(expected);
 const ready=expected.trim()!==""&&Number.isSafeInteger(count)&&count>0&&count<=1000&&count===a.length&&result.complete&&!invalid.length;
 async function photos(files:File[]){
  if(lock.current||!files.length)return;
  lock.current=true;setBusy(true);onBusy(true);setMessage("");
  let combined=recognized;
  try{
   for(const file of files){
    if(!file.type.startsWith("image/")||file.size>25*1024*1024)throw Error("Usa fotos de hasta 25 MB.");
    const bitmap=await createImageBitmap(file);
    try{
     const scale=Math.min(1,3000/Math.max(bitmap.width,bitmap.height));
     const canvas=window.document.createElement("canvas");canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
     const ctx=canvas.getContext("2d");if(!ctx)throw Error("No pude preparar la foto.");
     ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
     const lines=await ocrRegion(canvas,{x:0,y:0,w:canvas.width,h:canvas.height});
     const text=lines.map(l=>l.text).join("\n");
     combined=[combined,text].filter(Boolean).join("\n");setRecognized(combined);
    }finally{bitmap.close()}
   }
   setMessage("Fotos leídas localmente. Revisa el texto y copia únicamente la columna de seriales a la lista documental.");
  }catch(e){setMessage(e instanceof Error?e.message:"No se pudo leer la fotografía.")}
  finally{setBusy(false);lock.current=false;onBusy(false)}
 }
 function useScans(){setPhysical(scans.join("\n"));setMessage("Revisa las lecturas físicas y elimina solamente las lecturas repetidas del mismo equipo.")}
 async function copy(){try{await navigator.clipboard.writeText(a.join("\n"));setMessage("Lista conciliada copiada para revisión en WMS.")}catch{setMessage("No se pudo copiar; selecciona la lista física manualmente.")}}
 const style="w-full rounded border border-warehouse-border bg-warehouse-bg p-2 font-mono text-sm";
 return <section className="rounded-xl border border-warehouse-border bg-warehouse-panel p-4 space-y-3">
  <h2 className="font-semibold text-lg">Recepción: equipos vs. documento</h2><p className="text-xs text-warehouse-muted">Comparación literal independiente de la normalización anterior. No guarda en Supabase. Revisa las dos listas contra los originales.</p>
  <label className="block text-sm">Cantidad de equipos según guía<input className={style} inputMode="numeric" value={expected} onChange={e=>setExpected(e.target.value)}/></label>
  <button type="button" className="rounded border border-warehouse-border p-2" onClick={useScans}>Usar lecturas físicas actuales ({scans.length})</button>
  <label className="block text-sm">Seriales físicos (uno por línea)<textarea className={style} rows={5} value={physical} onChange={e=>setPhysical(e.target.value)}/></label>
  <label className="block text-sm">Fotografías de guía / internamiento<input type="file" accept="image/*" multiple disabled={busy} className="block w-full text-sm" onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value="";void photos(files)}}/></label>
  <label className="block text-sm">Tomar foto de una hoja<input type="file" accept="image/*" capture="environment" disabled={busy} className="block w-full text-sm" onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value="";void photos(files)}}/></label>
  {busy&&<p>Reconociendo texto en el dispositivo…</p>}
  <label className="block text-sm">Texto OCR para revisión<textarea className={style} disabled={busy} rows={5} value={recognized} onChange={e=>setRecognized(e.target.value)}/></label>
  <button type="button" disabled={busy} className="rounded border border-warehouse-border p-2" onClick={()=>{const values=explicitSerials(recognized);if(values.length)setDocument([document,values.join("\n")].filter(Boolean).join("\n"));setMessage(values.length?"Candidatos rotulados añadidos. Revisa contra todas las hojas.":"No encontré rótulos S/N. Copia la columna correspondiente desde el texto OCR.")}}>Extraer candidatos con rótulo S/N</button>
  <div className="rounded border border-warehouse-border p-3 space-y-2">
   <strong>Coincidencias encontradas en las fotografías</strong>
   <p className="text-sm">{evidence.matches.length} de {new Set(a).size} seriales físicos localizados literalmente · {evidence.repeated.length} repetidos en el texto</p>
   <details><summary className="text-sm">Ver coincidencias y contexto de la línea</summary><div className="max-h-64 overflow-auto">{evidence.candidates.map((x,i)=><p key={i} className="text-xs break-all"><b>{x.serial}</b> · línea {x.line}: {x.text}</p>)}</div></details>
   <details><summary className="text-sm">No encontrados ({evidence.missing.length})</summary><p className="break-all text-xs">{evidence.missing.join(", ")}</p></details>
   <p className="text-xs text-warehouse-muted">Esta búsqueda orienta la revisión; no acredita que el documento no tenga seriales ajenos. Comprueba todas las filas de las hojas originales y añade los seriales que falten en la lista documental.</p>
  </div>
  <label className="block text-sm">Lista documental revisada (uno por línea)<textarea className={style} rows={5} value={document} onChange={e=>setDocument(e.target.value)}/></label>
  <div className="grid grid-cols-2 gap-2 text-sm"><p>Coinciden: {result.matches.length}</p><p>Faltan: {result.missing.length}</p><p>Ajenos: {result.extra.length}</p><p>Duplicados físicos: {result.duplicatePhysical.length}</p><p>Duplicados documento: {result.duplicateDocument.length}</p><p>Formato inválido: {invalid.length}</p></div>
  {[["Faltantes",result.missing],["Ajenos",result.extra],["Duplicados físicos",result.duplicatePhysical],["Duplicados documento",result.duplicateDocument],["Inválidos",invalid]].map(([title,values])=><details key={String(title)} className="text-sm"><summary>{String(title)} ({(values as string[]).length})</summary><p className="break-all">{(values as string[]).join(", ")}</p></details>)}
  <p className="font-semibold">{ready?"Listas coinciden con la cantidad declarada; revisión humana obligatoria.":"Recepción pendiente de conciliación."}</p>
  <button type="button" disabled={!ready||busy} onClick={()=>void copy()} className="rounded border border-warehouse-border p-2 disabled:opacity-40">Copiar lista conciliada</button>
  <button type="button" disabled={!ready||busy||session.id==="legacy"||!session.reference} onClick={()=>void exportReceipt(session,count,a,b).then(()=>setMessage("Archivo de recepción preparado.")).catch(e=>setMessage(e instanceof Error?e.message:"No se pudo compartir."))} className="rounded border border-warehouse-border p-2 disabled:opacity-40">Compartir recepción de este producto con WMS</button>
  {!session.reference&&<p className="text-xs">Para transferir al WMS crea una sesión con la referencia del ingreso.</p>}
  {message&&<p role="status" className="text-sm">{message}</p>}
 </section>
}
