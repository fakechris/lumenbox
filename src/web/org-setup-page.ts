import { LUMEN_BASE, LUMEN_TYPE, LUMEN_BRAND, LUMEN_ACTIONS, LUMEN_THEME } from "./lumen-theme.ts";
import { localizePage } from "./page-locale.ts";

export function setupPage(zh: boolean) {
  const t = (cn:string, en:string) => zh ? cn : en;
  const title = t("选择组织数据存储","Choose organisation storage");
  const item = (mode:string, name:string, detail:string) => `
    <label><input type="radio" name="mode" value="${mode}" required><span><b>${name}</b><small>${detail}</small></span></label>`;
  return localizePage(`<!doctype html><html lang="${zh?"zh":"en"}">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,">
<title>${title} · {{@brand.title}}</title>{{@brand.meta}}<script>${LUMEN_THEME}</script>
<style>${LUMEN_BASE}${LUMEN_TYPE}${LUMEN_BRAND}${LUMEN_ACTIONS}
body{display:block;background:var(--rail)}main{max-width:650px;margin:auto;padding:clamp(22px,8vh,84px) 18px}
header,footer{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
a{color:var(--muted)}h1{font-size:24px;letter-spacing:-.02em;margin:28px 0 6px}
p,small{display:block;color:var(--muted);font-size:14px;margin:4px 0 0}
form{margin-top:24px}label{display:flex;align-items:flex-start;gap:12px;border:1px solid var(--border);border-radius:12px;background:var(--surface);margin:10px 0;padding:16px;cursor:pointer}
label:has(:checked){border-color:var(--accent);background:var(--accent-soft)}
input{margin:4px 0;accent-color:var(--accent)}b{font-size:15px;font-weight:600}
footer{margin-top:20px}footer p{flex:1;min-width:180px}#result{margin-top:20px;color:var(--soft)}#result[role=alert]{color:var(--bad)}
</style>
<main><header><div class="brand">{{@brand.home}}</div><a href="/?lang=${zh?"en":"zh"}">${zh?"English":"简体中文"}</a></header>
<h1>${title}</h1><p>${t("首次安装 · 数据库就绪后，再启动组织服务。","First installation · Prepare storage before starting the server.")}</p>
<form>
${item("sqlite","SQLite",t("数据保存在本机目录。适合试用和小团队，无需 Docker。","Local storage for trials and small teams. No Docker required."))}
${item("managed",t("PostgreSQL · 在本机部署","PostgreSQL · Local container"),
  t("确认后由 Docker Compose 启动独立数据库和持久卷，仅监听本机 55432 端口。","After confirmation, Docker Compose starts a dedicated database and volume on loopback port 55432."))}
${item("postgres",t("PostgreSQL · 连接已有实例","PostgreSQL · Existing instance"),
  t("请准备专用空数据库，在终端提供连接文件路径。无需 Docker。","Prepare a dedicated empty database. Enter the URI file path in the terminal. No Docker required."))}
${item("mysql",t("MySQL 8 · 连接已有实例","MySQL 8 · Existing instance"),
  t("使用专用空库和校验证书的 TLS，本机也可用 Unix 套接字。请在终端提供连接文件路径。","Use an empty dedicated database with verified TLS or a local Unix socket. Supply the URI file in the terminal."))}
<footer><p>${t("仅用于空目录。已有组织请使用离线迁移。","Empty home only. Use offline migration for an existing organisation.")}</p>
<button class="act-primary" disabled>${t("继续","Continue")}</button></footer></form>
<p id="result" role="status" aria-live="polite"></p></main>
<script>
const form=document.querySelector("form"),button=form.querySelector("button"),result=document.querySelector("#result");
form.onchange=()=>{button.disabled=!form.elements.mode.value};
form.onsubmit=async event=>{
  event.preventDefault();if(button.disabled)return;
  const mode=form.elements.mode.value;
  for(const field of form.elements)field.disabled=true;
  result.textContent="${t("请在启动向导的终端确认选项，初始化期间请勿关闭。","Confirm your selection in the terminal. Keep this page open during setup.")}";
  try{
    const response=await fetch("/setup/"+mode,{method:"POST",headers:{"X-Setup":"1"}});
    if(!response.ok){
      if(mode==="mysql" && await response.text()==="mysql-secure-login"){
        result.setAttribute("role","alert");
        result.textContent="${t("MySQL 需要安全认证。请用校验证书的 TLS 或本机 Unix 套接字连接，核对存储状态后重新启动向导。","MySQL requires verified TLS or a local Unix socket. Check storage status before restarting setup.")}";
        return;
      }
      throw Error();
    }
    const data=await response.json();
    form.hidden=true;document.querySelector("h1").textContent="${t("组织数据库已就绪","Organisation database ready")}";
    result.textContent=data.backend+" · Schema v"+data.current+" · ${t("校验通过。启动组织服务后，先在 /bootstrap 创建首位管理员，再进入 /admin。","Verified. Start Server, create the first administrator at /bootstrap, then open /admin.")}";
  }catch{
    result.setAttribute("role","alert");
    result.textContent="${t("未确认初始化成功。请查看终端提示，先核对存储状态。","Setup was not confirmed. Check the terminal and storage status before retrying.")}";
  }
};
</script></html>`,zh?"zh":"en");
}
