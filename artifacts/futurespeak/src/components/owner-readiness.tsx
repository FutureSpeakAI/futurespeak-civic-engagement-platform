import {useState,type FormEvent} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {useAct,errMsg,fmtDate} from '@/lib/fs';
import {useToast} from '@/hooks/use-toast';

type Row=Record<string,unknown>;
type Status='verified'|'failing'|'blocked'|'not_tested';
const labels:Record<string,string>={verified:'Verified by operator',failing:'Failed',blocked:'Blocked',not_tested:'Not tested'};
const tone:Record<string,string>={verified:'chip-accent',failing:'chip-bad',blocked:'chip-bad',not_tested:'chip-warn'};
type Entry={id:string;title:string;version:number;testedVersion:string;status:Status;evidence:string;reference:string;evidenceAt:string;nextAction:string;attestation:boolean};

export function OwnerReadiness({items,closed,isOwner,appRevision,attestation}:{items:Row[];closed:boolean;isOwner:boolean;appRevision:string|null;attestation:string}){
  const {run,pending}=useAct(),qc=useQueryClient(),{toast}=useToast();
  const [entry,setEntry]=useState<Entry|null>(null);
  const change=(patch:Partial<Entry>)=>setEntry(current=>current?{...current,...patch}:current);
  async function save(event:FormEvent){
    event.preventDefault();if(!entry)return;
    try{
      const {id,title,...data}=entry;
      const result=await run('prelaunch-readiness-save',id,{...data,evidenceAt:new Date(data.evidenceAt).toISOString()});
      if(!result.ok)throw Error(result.message);
      setEntry(null);await qc.invalidateQueries({queryKey:['prelaunch-admin']});
      toast({title:'Operator record saved',description:'The community remains closed.'});
    }catch(error){toast({title:'Record not saved',description:errMsg(error),variant:'destructive'});}
  }
  return <div className="space-y-4">
    <p className="text-sm">These are operator-recorded observations and attestations, not independent certification. All six required checks must be verified for this deployed source revision, observed within seven days, before the owner can open the community. Saving records never opens it.</p>
    <p className="hint break-all" data-testid="text-readiness-revision">Deployed source revision: {appRevision||'Not configured. Set APP_REVISION to the full Git commit SHA or sha256: source-manifest digest before recording verified checks.'}</p>
    {!closed&&<p className="hint">Reclose the community before changing readiness records or its earliest opening date.</p>}
    <div className="panel overflow-x-auto"><table className="w-full text-sm">
      <thead><tr className="text-left border-b border-border"><th className="p-3">Check</th><th className="p-3">Status</th><th className="p-3">Evidence and next action</th></tr></thead>
      <tbody>{items.map(row=>{
        const id=String(row.id),status=String(row.status||'not_tested');
        return <tr key={id} className="border-b border-border last:border-0 align-top" data-testid={`row-ready-${id}`}>
          <td className="p-3"><p className="font-medium">{String(row.title||id)}</p><p className="hint mt-1">{row.required?'Required for opening':'Separate operational status'}</p>
            {isOwner&&closed&&row.required===true&&<button className="btn btn-outline btn-sm mt-2" data-testid={`button-record-${id}`} onClick={()=>setEntry({id,title:String(row.title||id),version:Number(row.version)||0,testedVersion:appRevision||'unrecorded',status:'not_tested',evidence:'',reference:'',evidenceAt:'',nextAction:String(row.nextAction||''),attestation:false})}>Record observation</button>}
          </td>
          <td className="p-3"><span className={`chip ${status==='verified'&&row.currentForOpening!==true?'chip-warn':tone[status]||'chip-warn'}`}>{status==='verified'&&row.recordingKind!=='operator_recorded'?'Historical verified status':labels[status]||status}</span>
            {row.required===true&&<p className="hint mt-2">{row.currentForOpening===true?'Current for opening':'Does not currently satisfy opening'}</p>}
          </td>
          <td className="p-3"><p>{String(row.nextAction||'')}</p><p className="hint mt-1">{row.evidenceAt?`Observed ${fmtDate(String(row.evidenceAt),'MMM d, yyyy HH:mm')}`:'No observed time'}{row.version?` · record v${row.version}`:''}</p>
            <details className="mt-2"><summary className="cursor-pointer underline">Record details</summary><div className="mt-2 space-y-2 max-w-xl break-words">
              <p className="whitespace-pre-wrap">{String(row.evidence||'No recorded verification.')}</p>
              {!!row.reference&&<p className="whitespace-pre-wrap"><strong>Reference:</strong> {String(row.reference)}</p>}
              {!!row.testedVersion&&<p className="hint break-all">Tested source: {String(row.testedVersion)}</p>}
              <p className="hint">{row.recordingKind==='operator_recorded'?'Operator attestation; not independent certification.':row.version?'Historical record without this operator attestation.':'No operator attestation recorded.'}</p>
              {!!row.recordedAt&&<p className="hint">Recorded {fmtDate(String(row.recordedAt),'MMM d, yyyy HH:mm')}{row.recordedBy?` by ${row.recordedBy}`:''}</p>}
            </div></details>
          </td>
        </tr>;
      })}</tbody>
    </table></div>
    {entry&&isOwner&&closed&&<form onSubmit={save} className="panel p-5 space-y-4" data-testid="form-readiness-record">
      <h3 className="font-display text-xl">Record: {entry.title}</h3>
      <p className="hint">Describe what was actually checked and observed. Include a report, run, checklist or source reference that the operator can retrieve. Keep credentials, personal records and secrets out of these notes.</p>
      <label className="block">Outcome<select className="input mt-1" value={entry.status} onChange={event=>change({status:event.target.value as Status})} data-testid="select-readiness-status">
        <option value="not_tested">Not tested</option><option value="blocked">Blocked</option><option value="failing">Failed</option><option value="verified" disabled={!appRevision}>Verified by operator</option>
      </select></label>
      <label className="block">Actual observed time (your local time)<input className="input mt-1" type="datetime-local" required value={entry.evidenceAt} onChange={event=>change({evidenceAt:event.target.value})} data-testid="input-readiness-time" /></label>
      <label className="block">Observations and result<textarea className="input mt-1 min-h-28" required minLength={40} maxLength={10000} value={entry.evidence} onChange={event=>change({evidence:event.target.value})} data-testid="input-readiness-evidence" /></label>
      <label className="block">Evidence reference<textarea className="input mt-1" required minLength={8} maxLength={2000} value={entry.reference} onChange={event=>change({reference:event.target.value})} data-testid="input-readiness-reference" /></label>
      <div><label className="block" htmlFor="readiness-next-action">Next action{entry.status==='verified'?' (optional)':''}</label><textarea id="readiness-next-action" className="input mt-1" required={entry.status!=='verified'} minLength={entry.status==='verified'?0:10} maxLength={2000} value={entry.nextAction} onChange={event=>change({nextAction:event.target.value})} /></div>
      <p className="hint break-all">This record concerns {entry.testedVersion}. Recording time does not replace the observed time.</p>
      <label className="flex gap-3 items-start text-sm"><input className="mt-1" type="checkbox" required checked={entry.attestation} onChange={event=>change({attestation:event.target.checked})} data-testid="checkbox-readiness-attestation" /><span>{attestation}</span></label>
      <div className="flex flex-wrap gap-2"><button className="btn btn-ink" type="submit" disabled={pending||!entry.attestation} data-testid="button-save-readiness">Save operator record</button><button className="btn btn-outline" type="button" onClick={()=>setEntry(null)}>Cancel</button></div>
    </form>}
  </div>;
}

export function OpeningDateControl({closed,isOwner,version,notBefore}:{closed:boolean;isOwner:boolean;version:unknown;notBefore:unknown}){
  const {run,pending}=useAct(),qc=useQueryClient(),{toast}=useToast();
  const [edit,setEdit]=useState<{version:number;notBefore:string;reason:string}|null>(null);
  async function save(event:FormEvent){
    event.preventDefault();if(!edit)return;
    try{
      const result=await run('prelaunch-opening-date',undefined,{...edit,notBefore:new Date(edit.notBefore).toISOString()});
      if(!result.ok)throw Error(result.message);
      setEdit(null);await qc.invalidateQueries();toast({title:'Earliest opening date saved',description:'The community remains closed. Opening still requires a separate owner action.'});
    }catch(error){toast({title:'Date not saved',description:errMsg(error),variant:'destructive'});}
  }
  return <div className="border-t border-border mt-5 pt-5 space-y-3">
    <p className="text-sm" data-testid="text-earliest-opening"><strong>Earliest opening:</strong> {typeof notBefore==='string'?fmtDate(notBefore,'MMM d, yyyy HH:mm'):'Not available'} (your local time). This is a minimum date, not an automatic opening.</p>
    {closed&&isOwner&&typeof version==='number'&&!edit&&<button className="btn btn-outline btn-sm" onClick={()=>setEdit({version,notBefore:'',reason:''})} data-testid="button-opening-date">Change earliest opening date</button>}
    {closed&&isOwner&&edit&&<form onSubmit={save} className="space-y-3 max-w-xl" data-testid="form-opening-date">
      <label className="block">New earliest opening (your local time)<input className="input mt-1" type="datetime-local" required value={edit.notBefore} onChange={event=>setEdit({...edit,notBefore:event.target.value})} data-testid="input-opening-date" /></label>
      <label className="block">Reason for the change<textarea className="input mt-1" required minLength={10} maxLength={300} value={edit.reason} onChange={event=>setEdit({...edit,reason:event.target.value})} /></label>
      <div className="flex flex-wrap gap-2"><button type="submit" className="btn btn-ink" disabled={pending}>Save date and keep closed</button><button type="button" className="btn btn-outline" onClick={()=>setEdit(null)}>Cancel</button></div>
    </form>}
  </div>;
}
