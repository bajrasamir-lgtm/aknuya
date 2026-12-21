export type AkunyaInvitation = {kind:"none"}|{kind:"invalid"}|{kind:"valid";code:string};
const invitationCode=/^[0-9a-f]{32}$/;
const deviceCode=/^[0-9a-f]{64}$/;

/**
 * Parse only an invitation fragment. Once recognized, discard the entire fragment
 * before mounting the board or making an API request. Do not accept query codes.
 */
export function extractAkunyaInvitation(pathname:string,search:string,hash:string):
  {invitation:AkunyaInvitation;cleanPath:string|null} {
  const params=new URLSearchParams(hash.startsWith("#")?hash.slice(1):hash);
  const values=params.getAll("akunya_invite");
  const query=new URLSearchParams(search);
  if(query.has("akunya_invite")){
    // A misformatted query invitation is never accepted, even if a fragment is present.
    query.delete("akunya_invite");
    const replacement=query.toString();
    return {invitation:{kind:"invalid"},cleanPath:pathname+(replacement?"?"+replacement:"")};
  }
  if(!values.length)return {invitation:{kind:"none"},cleanPath:null};
  const cleanPath=pathname+search;
  // Never combine enrollment with another auth or application fragment.
  if(values.length!==1||[...params.keys()].length!==1||!invitationCode.test(values[0])){
    return {invitation:{kind:"invalid"},cleanPath};
  }
  return {invitation:{kind:"valid",code:values[0]},cleanPath};
}

export function makeAkunyaRpcRequest(origin:string,action:string,code:string,args:Record<string,unknown>={}){
  const requestURL=origin+"/rest/v1/rpc/akunya_canonical_v2";
  return {url:requestURL,init:{method:"POST",credentials:"omit",referrerPolicy:"no-referrer",cache:"no-store",
    body:JSON.stringify({p_action:action,p_code:code,p_args:args})} satisfies RequestInit};
}

type PairResponse={ok?:unknown;device?:unknown};
/**
 * A server pairing acknowledgment is insufficient: verify canonical authorization
 * before storing the passwordless session. Neither failure path persists a token.
 */
export async function completeAkunyaEnrollment<T>(
  code:string,
  pair:(code:string)=>Promise<unknown>,
  authorize:(device:string)=>Promise<T>,
  save:(device:string)=>void,
):Promise<{device:string;snapshot:T}> {
  if(!invitationCode.test(code))throw Error("Ungültige Gerätefreigabe.");
  const reply=await pair(code) as PairResponse|null;
  if(!reply||reply.ok!==true||typeof reply.device!=="string"||!deviceCode.test(reply.device))throw Error("Gerätefreigabe nicht bestätigt.");
  const snapshot=await authorize(reply.device);
  if(!snapshot)throw Error("Kein freigegebener gemeinsamer Arbeitsstand.");
  save(reply.device);
  return {device:reply.device,snapshot};
}
