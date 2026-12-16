// Product names are labels, not identity. A separate session ID scopes all data.
export type ProductSession={id:string;product:string;reference:string;createdAt:string}
export function validSessionName(name:string){return name.trim().length>=1&&name.trim().length<=120}
export function sessionStorageKey(id:string){
 if(id==='legacy')return 'serialdata:persistence:v1'
 if(!/^[a-zA-Z0-9-]{1,80}$/.test(id))throw Error('Invalid session')
 return 'serialdata:product-session:v1:'+id
}
export function makeProductSession(id:string,product:string,reference:string,createdAt:string):ProductSession{
 if(!validSessionName(product)||reference.trim().length>160||id==='legacy')throw Error('Invalid product session')
 sessionStorageKey(id)
 return {id,product:product.trim(),reference:reference.trim(),createdAt}
}
export function validRegistry(v:unknown):v is ProductSession[]{
 return Array.isArray(v)&&v.length<=500&&v.every(x=>x&&typeof x.id==='string'&&x.id!=='legacy'&&/^[a-zA-Z0-9-]{1,80}$/.test(x.id)&&typeof x.product==='string'&&validSessionName(x.product)&&typeof x.reference==='string'&&x.reference.length<=160&&typeof x.createdAt==='string')&&new Set(v.map(x=>x.id)).size===v.length
}
