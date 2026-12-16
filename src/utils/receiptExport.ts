import type {ProductSession} from "@/utils/productSessions";
import {compareExact,validSerial} from "@/utils/exactSerial";
import {Capacitor} from "@capacitor/core";
export async function exportReceipt(session:ProductSession,quantity:number,physical:string[],document:string[]){
 if(session.id==="legacy"||!session.reference||!Number.isInteger(quantity)||quantity<1||quantity>1000||physical.length!==quantity||document.length!==quantity||!physical.every(validSerial)||!document.every(validSerial)||!compareExact(physical,document).complete)throw Error("Necesitas una sesión de producto con guía, cantidad y listas conciliadas.");
 const packet={format:"rsac-serial-receipt-v1",session_id:session.id,product_name:session.product,document_ref:session.reference,quantity,physical,document_serials:document};
 const text=JSON.stringify(packet,null,2);
 const filename="recepcion-"+session.id+".json";
 if(Capacitor.isNativePlatform()){
  const {Filesystem,Directory,Encoding}=await import("@capacitor/filesystem");
  const saved=await Filesystem.writeFile({path:filename,data:text,directory:Directory.Cache,encoding:Encoding.UTF8});
  const {Share}=await import("@capacitor/share");
  await Share.share({title:"Recepción "+session.product,url:saved.uri,dialogTitle:"Compartir archivo para WMS"});
 }else{
  const url=URL.createObjectURL(new Blob([text],{type:"application/json"}));
  const a=window.document.createElement("a");a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
 }
}
