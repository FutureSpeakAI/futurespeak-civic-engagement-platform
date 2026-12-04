/**
 * Explicit isolated-test transport policy, never loaded by the production app.
 * Application/worker TCP connections are loopback or Unix sockets only.
 * This permits the capture SMTP server and isolated PostgreSQL, not real posts,
 * payment calls, OAuth requests or outside mail delivery.
 */
import net from "node:net";
const original=net.Socket.prototype.connect;
function permitted(first,second){
 const value=Array.isArray(first)?first[0]:first;
 if(typeof value==="string")return value.startsWith("/")||value.startsWith("\\\\");
 if(typeof value==="object"&&value?.path)return true;
 const host=typeof value==="object"?(value.host||value.hostname||"localhost"):typeof second==="string"?second:"localhost";
 return ["localhost","127.0.0.1","::1","[::1]"].includes(String(host).toLowerCase());
}
net.Socket.prototype.connect=function(...args){if(!permitted(args[0],args[1]))throw new Error("Synthetic-user transport policy rejected a non-loopback application connection; no external action was permitted.");return original.apply(this,args);};
