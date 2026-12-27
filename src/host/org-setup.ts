import { createServer } from "node:http";
import { createInterface } from "node:readline/promises";
import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { assertFreshHome, setupOrganisation } from "./org-migrate.ts";
import { startPostgres } from "./org-managed-postgres.ts";
import { setupPage } from "../web/org-setup-page.ts";

type Mode = "sqlite" | "managed" | "postgres" | "mysql";
type Output = (line:string) => void;

export function installStorage(home: string, args: string[]) {
  const [mode, value] = args;
  return setupOrganisation(home,()=>{
    if (mode === "sqlite" && args.length === 1) return {backend:"sqlite"};
    if ((mode === "postgres" || mode === "mysql") && args.length === 2 && value && !value.includes("://")) {
      const uriPath = resolve(value);
      const file = statSync(uriPath);
      if (!file.isFile() || file.size > 16384 || realpathSync(uriPath).startsWith(realpathSync(home)+sep)) throw new Error("Expected a separate URI file");
      return {backend:mode,uriPath};
    }
    if (mode === "managed" && (args.length === 1 || (args.length === 2 && /^\d{4,5}$/.test(value!)))) {
      return {backend:"postgres",uriPath:startPostgres(realpathSync(home)+".postgres",Number(value ?? "55432"))};
    }
    throw new Error("Invalid storage selection");
  });
}

// One local choice, explicitly confirmed by the person who launched the command.
// No connection parameters, paths or credentials cross the HTTP boundary.
export function chooseStorage(out: Output, confirm: (mode:Mode)=>Promise<ReturnType<typeof installStorage>>) {
  return new Promise<void>((done,fail)=>{
    let origin = "", busy = false;
    const server = createServer(async (req,res)=>{
      res.setHeader("Cache-Control","no-store");
      res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
      if (!origin || "http://"+req.headers.host !== origin) { res.writeHead(403).end(); return; }
      if (req.method==="GET" && /^\/(\?lang=(zh|en))?$/.test(req.url ?? "")) {
        res.writeHead(200,{"content-type":"text/html; charset=utf-8"}).end(setupPage(req.url!=="/?lang=en"));
        return;
      }
      const mode = /^\/setup\/(sqlite|managed|postgres|mysql)$/.exec(req.url ?? "")?.[1] as Mode | undefined;
      if (!mode || req.method!=="POST" || req.headers.origin!==origin || req.headers["x-setup"]!=="1") { res.writeHead(403).end(); return; }
      if (busy) { res.writeHead(409).end(); return; }
      busy = true;
      clearTimeout(timer);
      try {
        const {backend,current} = await confirm(mode);
        res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({backend,current}));
        done();
      } catch (error) { res.writeHead(400).end(); fail(error); }
      finally { server.close(); }
    });
    const timer = setTimeout(()=>{server.close();fail(new Error("Setup expired"));},600_000);
    server.once("error",error=>{clearTimeout(timer);fail(error)});
    server.listen(0,"127.0.0.1",()=>{
      const address = server.address();
      if (!address || typeof address==="string") return;
      origin = "http://127.0.0.1:"+address.port;
      out(origin+"/");
    });
  });
}

export async function setupCommand(home:string,args:string[],out:Output,err:Output) {
  const usage = "lumenbox org-db setup [sqlite | managed [port] | postgres <uri-file> | mysql <uri-file>]";
  try { assertFreshHome(home); }
  catch { err("Existing home. Use org-db status and the offline migration procedure."); return 1; }
  try {
    if (args.length) out(JSON.stringify(installStorage(home,args)));
    else {
      if (!process.stdin.isTTY) { err(usage); return 1; }
      const input = createInterface({input:process.stdin,output:process.stdout});
      try {
        await chooseStorage(out,async mode=>{
          const answer = await input.question("Initialise "+resolve(home)+" using "+mode+"? Type "+mode+" to confirm: ");
          if (answer.trim()!==mode) throw new Error("Cancelled");
          const path = (mode==="postgres" || mode==="mysql") ? await input.question("Path to the "+mode+" URI file: ") : undefined;
          const result = installStorage(home,path===undefined?[mode]:[mode,path.trim()]);
          out(JSON.stringify(result));
          return result;
        });
      } finally { input.close(); }
    }
    return 0;
  } catch {
    err("Setup not confirmed. Run org-db status. Check the empty home, dedicated empty database, connection file and schema creation rights.");
    if (existsSync(resolve(home)+".postgres")) err("Managed deployment retained beside the home (.postgres). Inspect Compose, port and volume before retrying.");
    err(usage);
    return 1;
  }
}
