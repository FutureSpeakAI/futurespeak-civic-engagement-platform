/** Exact owned Unix-socket transport only; loaded solely by the opt-in fixture. */
import net from "node:net";

const permitted=process.env.EVIDENCE_TEST_SOCKET_PATH;
if(!/^\/tmp\/fs-elig-[A-Za-z0-9_-]+\/socket\/\.s\.PGSQL\.55432$/.test(permitted||"")){
  throw new Error("The isolated database fixture has no authorized Unix socket.");
}
const original=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
  const first=Array.isArray(args[0])?args[0][0]:args[0];
  const path=typeof first==="string"?first:first&&typeof first==="object"?first.path:undefined;
  if(path!==permitted)throw new Error("Isolated evidence fixture refused a connection outside its newly created Unix socket.");
  return original.apply(this,args);
};
globalThis.fetch=async()=>{throw new Error("HTTP is disabled in the isolated evidence database fixture.");};
