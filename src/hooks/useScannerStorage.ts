"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import type {DocumentDraft,ExpectedSerialEntry,NormalizationConfig,NormalizedScan,PersistedState,ScannerConfig} from "@/types/scanner";
import {defaultNormalizationConfig} from "@/utils/serialNormalizer";
import {sessionStorageKey} from "@/utils/productSessions";

const DB="serialdata-db", STORE="kv";
const queues=new Map<string,Promise<void>>();
const blankDraft=():DocumentDraft=>({physical:"",document:"",recognized:"",expected:""});
function emptyState():PersistedState{
 const now=new Date().toISOString();
 return {scans:[],expected:[],expectedFileName:"",expectedColumn:"",normalization:defaultNormalizationConfig(),scanner:{cooldownMs:1300,soundEnabled:true,vibrateEnabled:true,torchOn:false,facingMode:"environment",serialOnly:true},createdAt:now,updatedAt:now,documentDraft:blankDraft()};
}
function restore(v:unknown):PersistedState{
 if(!v||typeof v!=="object")throw Error("Formato de sesión inválido.");
 const x=v as Partial<PersistedState>;
 if(!Array.isArray(x.scans)||!Array.isArray(x.expected))throw Error("No se pudo verificar la sesión guardada.");
 const base=emptyState(),draft=x.documentDraft;
 return {...base,...x,normalization:{...base.normalization,...x.normalization},scanner:{...base.scanner,...x.scanner},documentDraft:draft&&["physical","document","recognized","expected"].every(k=>typeof draft[k as keyof DocumentDraft]==="string")?draft:blankDraft()};
}
function openDB():Promise<IDBDatabase>{
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open(DB,1);
  req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE)};
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });
}
async function readDB(key:string):Promise<unknown>{
 const db=await openDB();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction(STORE,"readonly"),req=tx.objectStore(STORE).get(key);
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });}finally{db.close()}
}
async function writeDB(key:string,value:PersistedState):Promise<void>{
 const db=await openDB();
 try{await new Promise<void>((resolve,reject)=>{
  const tx=db.transaction(STORE,"readwrite");tx.objectStore(STORE).put(value,key);
  tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
 });}finally{db.close()}
}
// Session is immutable for each mounted workspace (parent uses key=session.id).
export function useScannerStorage(sessionId="legacy"){
 const key=sessionStorageKey(sessionId),idbKey=sessionId==="legacy"?"persistence":key;
 const [state,setState]=useState<PersistedState>(emptyState),[hydrated,setHydrated]=useState(false),[storageError,setStorageError]=useState(""),[saving,setSaving]=useState(false);
 const live=useRef(state),ready=useRef(false),mounted=useRef(false),revision=useRef(0);
 useEffect(()=>{
  let cancelled=false;mounted.current=true;ready.current=false;setHydrated(false);
  async function hydrate(){
   try{
    await queues.get(key);
    const local=localStorage.getItem(key),flag=localStorage.getItem(key+":idb");
    let saved:unknown=local?JSON.parse(local):null;
    if(flag||!local){const backup=await readDB(idbKey);if(backup)saved=backup;else if(flag)throw Error("Falta el respaldo IndexedDB. No se sobrescribirá la sesión.");}
    if(cancelled)return;
    const next=saved?restore(saved):emptyState();
    live.current=next;setState(next);ready.current=true;setHydrated(true);
   }catch(e){if(!cancelled)setStorageError(e instanceof Error?e.message:"No se pudo recuperar la sesión.");}
  }
  void hydrate();
  return()=>{cancelled=true;mounted.current=false;ready.current=false};
 },[key,idbKey]);
 const mutate=useCallback((fn:(old:PersistedState)=>PersistedState)=>{
  if(!ready.current||!mounted.current)return;
  const next={...fn(live.current),updatedAt:new Date().toISOString()};
  live.current=next;setState(next);
  const rev=++revision.current;
  setSaving(true);setStorageError("");
  const task=(queues.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{
   // IndexedDB commit before pointer. No truncated local summary can overwrite data.
   await writeDB(idbKey,next);
   try{localStorage.setItem(key+":idb","1");}catch{/* IndexedDB still holds the full state. */}
   try{localStorage.removeItem(key);}catch{/* preserve existing data if storage unavailable */}
  });
  queues.set(key,task);
  void task.then(()=>{if(mounted.current&&revision.current===rev)setSaving(false)},()=>{
   if(mounted.current&&revision.current===rev){setSaving(false);setStorageError("No se pudo guardar. No cambies de sesión; exporta o vuelve a intentar.");}
  }).finally(()=>{if(queues.get(key)===task)queues.delete(key)});
 },[key,idbKey]);
 const setScans=useCallback((fn:(old:NormalizedScan[])=>NormalizedScan[])=>mutate(s=>({...s,scans:fn(s.scans)})),[mutate]);
 const addScan=useCallback((scan:NormalizedScan)=>mutate(s=>({...s,scans:[...s.scans,scan]})),[mutate]);
 const clearScans=useCallback(()=>mutate(s=>({...s,scans:[]})),[mutate]);
 const setExpected=useCallback((expected:ExpectedSerialEntry[],fileName:string,column:string)=>mutate(s=>({...s,expected,expectedFileName:fileName,expectedColumn:column})),[mutate]);
 const setNormalization=useCallback((normalization:NormalizationConfig)=>mutate(s=>({...s,normalization})),[mutate]);
 const setScannerConfig=useCallback((cfg:Partial<ScannerConfig>)=>mutate(s=>({...s,scanner:{...s.scanner,...cfg}})),[mutate]);
 const setDocumentDraft=useCallback((patch:Partial<DocumentDraft>)=>mutate(s=>({...s,documentDraft:{...(s.documentDraft||blankDraft()),...patch}})),[mutate]);
 const resetAll=useCallback(()=>mutate(()=>emptyState()),[mutate]);
 return {state,hydrated,storageError,saving,persistedViaIdb:true,setScans,addScan,clearScans,setExpected,setNormalization,setScannerConfig,setDocumentDraft,resetAll};
}
