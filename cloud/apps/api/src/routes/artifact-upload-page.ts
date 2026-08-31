import type { ApiConfig } from '../config.js'
import { renderArtifactBrowserAuthScript } from './artifact-browser-auth.js'

const ORCA_LOGO_PATH =
  'm 177.81311,248.33334 c 23.82304,-41.29793 40.54045,-66.84626 49.51207,-75.66667 6.81685,-6.70196 10.07373,-8.7374 20.07265,-12.54475 34.57822,-13.16655 61.04674,-26.78733 72.37222,-37.24295 9.62924,-8.88966 9.34286,-9.01142 -23.43671,-9.964 -35.71756,-1.03796 -43.72989,0.42119 -62.17546,11.323 -16.72118,9.88265 -34.20103,30.11225 -42.74704,49.47157 -2.57353,5.82985 -14.81294,44.3056 -27.96399,87.90747 -2.86036,9.48343 -3.02466,11.71633 -0.86213,11.71633 0.44382,0 7.29659,-11.25 15.22839,-25 z m -65.14644,-8.32267 C 120,239.3326 130.5,237.50979 136,235.95998 c 5.5,-1.5498 12.25,-3.13783 15,-3.52895 2.75,-0.39111 5,-0.95485 5,-1.25275 0,-0.29789 2.15135,-7.58487 4.78078,-16.19328 8.49209,-27.80201 12.21334,-40.41629 21.13747,-71.65166 4.81891,-16.86667 11.23502,-39.185 14.25802,-49.596301 5.12803,-17.66103 5.74763,-23.07037 2.64253,-23.07037 -1.84887,0 -4.07048,6.908293 -16.72243,52.000001 -21.78975,77.65896 -20.80806,74.74393 -26.84794,79.72251 -7.5925,6.25838 -25.03916,14.82524 -36.10856,17.73044 -17.0947,4.48656 -33.410599,3.86724 -53.116765,-2.01622 -18.569242,-5.54403 -23.142662,-5.80284 -33.639754,-1.9037 -5.875424,2.18242 -9.864152,5.04363 -16.716684,11.99127 -4.95,5.0187 -9.0000001,10.02884 -9.0000001,11.13364 0,1.75174 5.9276921,2.00299 46.3333351,1.96383 25.483334,-0.0247 52.333338,-0.59969 59.666668,-1.27777 z M 252.69513,104.63708 c 12.18267,-3.48651 15.77304,-7.895503 9.63821,-11.835773 -10.19296,-6.546726 -36.19849,-1.77301 -41.19436,7.561863 -1.2556,2.3461 -0.98698,3.2037 1.68353,5.375 2.69471,2.19098 4.59991,2.47691 12.53928,1.88189 5.14899,-0.3859 12.94899,-1.72824 17.33334,-2.98298 z'

export function renderArtifactUploadPage(config: ApiConfig): string {
  const maxBytesLabel = formatBytes(config.artifactMaxBytes)
  const ttlLabel = formatTtlLabel(config.artifactTtlHours)

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Orca Artifacts Share</title>
<link rel="icon" href="https://www.onorca.dev/favicon.ico" sizes="any">
<style>
:root{
  color-scheme:dark;
  --background:#0a0a0a;
  --foreground:#fafafa;
  --card:#171717;
  --card-foreground:#fafafa;
  --primary:#e5e5e5;
  --primary-foreground:#171717;
  --secondary:#262626;
  --secondary-foreground:#fafafa;
  --muted:#262626;
  --muted-foreground:#a1a1a1;
  --accent:#404040;
  --accent-foreground:#fafafa;
  --destructive:#ff6568;
  --border:rgb(255 255 255 / 0.07);
  --input:rgb(255 255 255 / 0.15);
  --ring:#737373;
  --success:#4ade80;
  --radius:0.625rem;
  --radius-sm:calc(var(--radius)*0.6);
  --radius-md:calc(var(--radius)*0.8);
  --radius-lg:var(--radius);
  --font-sans:"Geist",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
  --font-mono:"SF Mono",SFMono-Regular,ui-monospace,Menlo,Consolas,monospace;
}
*{box-sizing:border-box}
html,body{min-height:100%;margin:0}
body{
  min-height:100vh;
  display:flex;
  flex-direction:column;
  background:var(--background);
  color:var(--foreground);
  font-family:var(--font-sans);
  font-size:14px;
  letter-spacing:0.01em;
  -webkit-font-smoothing:antialiased;
}
button,input{font:inherit}
button:disabled{cursor:not-allowed;opacity:.55}
a{color:inherit;text-decoration:none}
:focus-visible{outline:none;box-shadow:0 0 0 2px var(--background),0 0 0 4px var(--ring)}
.hide{display:none!important}
.topbar{
  position:sticky;
  top:0;
  z-index:50;
  height:48px;
  border-bottom:1px solid var(--border);
  background:color-mix(in srgb,var(--background) 88%,transparent);
  backdrop-filter:blur(12px);
}
.topbar-in{
  max-width:1080px;
  height:100%;
  margin:0 auto;
  padding:0 24px;
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:14px;
}
.brand{display:flex;align-items:center;gap:8px;min-width:0}
.brand-logo{
  width:24px;
  height:18px;
  display:grid;
  place-items:center;
  color:var(--foreground);
  flex:none;
}
.brand-logo svg{display:block;width:24px;height:16px}
.brand .word{font-weight:600;font-size:13px;letter-spacing:.01em}
.brand .sub{font-size:13px;color:var(--muted-foreground);margin-left:2px}
.topnav{display:flex;align-items:center;gap:4px}
.topnav a.lk{
  height:28px;
  display:inline-flex;
  align-items:center;
  padding:0 9px;
  border-radius:var(--radius-sm);
  color:var(--muted-foreground);
  font-size:13px;
  transition:background .12s,color .12s;
}
.topnav a.ico{
  width:28px;
  height:28px;
  display:grid;
  place-items:center;
  border-radius:var(--radius-sm);
  color:var(--muted-foreground);
  transition:background .12s,color .12s;
}
.topnav a.ico svg{width:16px;height:16px}
.topnav a:hover{background:var(--accent);color:var(--foreground)}
.main{flex:1;width:100%}
.content{
  width:min(540px,100%);
  min-height:calc(100vh - 48px);
  margin:0 auto;
  padding:48px 24px 28px;
  display:flex;
  flex-direction:column;
}
.eyebrow{
  margin:0 0 8px;
  color:var(--muted-foreground);
  font-size:11px;
  font-weight:600;
  letter-spacing:.05em;
  text-transform:uppercase;
}
.title{margin:0 0 6px;font-size:18px;font-weight:600;line-height:1.3}
.subtitle{margin:0 0 20px;color:var(--muted-foreground);font-size:13px;line-height:1.45}
.sessionbar{
  min-height:40px;
  margin:0 0 14px;
  padding:8px 10px 8px 8px;
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:12px;
  border:1px solid var(--border);
  border-radius:var(--radius-md);
  background:color-mix(in srgb,var(--card) 72%,transparent);
  color:var(--muted-foreground);
  font-size:12px;
}
.session-id{display:flex;align-items:center;gap:10px;min-width:0}
.session-avatar{
  width:26px;
  height:26px;
  display:grid;
  place-items:center;
  flex:none;
  border-radius:999px;
  background:var(--secondary);
  color:var(--foreground);
  font-size:11px;
  font-weight:600;
  letter-spacing:.02em;
}
.session-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sessionbar strong{color:var(--foreground);font-weight:500}
.authgate{display:flex;flex-direction:column;align-items:center;padding:40px 28px;text-align:center}
.authgate .di{
  width:48px;
  height:48px;
  display:grid;
  place-items:center;
  margin-bottom:16px;
  border:1px solid var(--border);
  border-radius:var(--radius-md);
  background:var(--secondary);
  color:var(--muted-foreground);
}
.authgate .di svg{width:22px;height:22px}
.authgate-title{margin:0 0 6px;font-size:15px;font-weight:600}
.authgate-copy{max-width:340px;margin:0 0 20px;color:var(--muted-foreground);font-size:13px;line-height:1.5}
.auth-status{min-height:18px;margin-top:14px;color:var(--muted-foreground);font-size:12px;line-height:1.45}
.auth-status[data-kind="error"]{color:var(--destructive)}
.auth-status:empty{display:none}
.composer{
  overflow:hidden;
  border:1px solid var(--border);
  border-radius:var(--radius-lg);
  background:var(--card);
}
.row{padding:18px;border-bottom:1px solid var(--border)}
.row:last-child{border-bottom:0}
.dropstrip{
  min-height:260px;
  display:flex;
  flex-direction:column;
  align-items:center;
  justify-content:center;
  gap:14px;
  padding:32px;
  border:1px dashed color-mix(in srgb,var(--muted-foreground) 30%,var(--border));
  border-radius:var(--radius-md);
  background:rgb(255 255 255 / .02);
  text-align:center;
  cursor:pointer;
  transition:border-color .15s,box-shadow .15s,background .15s;
}
.dropstrip:hover{
  background:rgb(255 255 255 / .04);
  border-color:color-mix(in srgb,var(--muted-foreground) 42%,var(--border));
}
.dropstrip:focus-visible{box-shadow:0 0 0 3px color-mix(in srgb,var(--ring) 50%,transparent)}
.dropstrip[data-active="true"]{
  border-color:var(--ring);
  border-style:solid;
  background:rgb(255 255 255 / .04);
  box-shadow:0 0 0 3px color-mix(in srgb,var(--ring) 50%,transparent);
}
.dropstrip .di{
  width:52px;
  height:52px;
  display:grid;
  place-items:center;
  flex:none;
  border-radius:var(--radius-md);
  background:var(--secondary);
  color:var(--muted-foreground);
}
.dropstrip .di svg{width:26px;height:26px}
.dropcopy{display:flex;flex-direction:column;gap:2px}
.dt{font-size:14px;font-weight:500}
.dt .browse{
  text-decoration:underline;
  text-decoration-color:color-mix(in srgb,var(--muted-foreground) 70%,transparent);
  text-underline-offset:2px;
}
.dropstrip:hover .dt .browse{text-decoration-color:var(--foreground)}
.dm{margin-top:4px;color:var(--muted-foreground);font-family:var(--font-mono);font-size:12px}
.filestrip{display:flex;align-items:center;gap:12px}
.ext{
  width:36px;
  height:36px;
  display:grid;
  place-items:center;
  flex:none;
  border:1px solid var(--border);
  border-radius:var(--radius-md);
  color:var(--muted-foreground);
  font-family:var(--font-mono);
  font-size:10px;
  font-weight:500;
  letter-spacing:.02em;
}
.filestrip .info{min-width:0;flex:1}
.fname{
  display:block;
  font-size:13px;
  font-weight:500;
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
}
.fmeta{
  display:block;
  margin-top:2px;
  color:var(--muted-foreground);
  font-family:var(--font-mono);
  font-size:12px;
}
.icon-btn{
  width:32px;
  height:32px;
  display:grid;
  place-items:center;
  flex:none;
  border:0;
  border-radius:var(--radius-sm);
  background:transparent;
  color:var(--muted-foreground);
  cursor:pointer;
  transition:background .12s,color .12s;
}
.icon-btn:hover{background:var(--accent);color:var(--foreground)}
.icon-btn svg{width:16px;height:16px}
.btn{
  height:34px;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:7px;
  padding:0 14px;
  border:1px solid transparent;
  border-radius:var(--radius-md);
  font-size:13px;
  font-weight:500;
  white-space:nowrap;
  cursor:pointer;
  transition:background .12s,border-color .12s,color .12s,opacity .12s;
}
.btn-primary{background:var(--primary);color:var(--primary-foreground)}
.btn-primary:hover:not(:disabled){background:#fff}
.btn-ghost{background:transparent;color:var(--muted-foreground)}
.btn-ghost:hover:not(:disabled){background:var(--accent);color:var(--foreground)}
.btn-outline{border-color:var(--border);background:transparent;color:var(--muted-foreground)}
.btn-outline:hover:not(:disabled){
  background:var(--accent);
  color:var(--foreground);
  border-color:color-mix(in srgb,var(--muted-foreground) 35%,var(--border));
}
.statusline{
  min-height:16px;
  margin-top:14px;
  color:var(--muted-foreground);
  font-size:12px;
  line-height:1.45;
}
.statusline[data-kind="error"]{color:var(--destructive)}
.result-head{
  display:flex;
  align-items:flex-start;
  gap:12px;
  margin-bottom:18px;
}
.result-check{
  width:28px;
  height:28px;
  display:grid;
  place-items:center;
  flex:none;
  border-radius:999px;
  background:color-mix(in srgb,var(--success) 14%,transparent);
  color:var(--success);
}
.result-check svg{width:14px;height:14px}
.resultcard.is-deleted .result-check{
  background:var(--secondary);
  color:var(--muted-foreground);
}
.result-heading{min-width:0;flex:1}
.result-ready{
  margin:0;
  font-size:14px;
  font-weight:600;
  line-height:1.35;
}
.result-note{
  margin:4px 0 0;
  color:var(--muted-foreground);
  font-size:12px;
  line-height:1.45;
}
.result-label{
  margin-bottom:8px;
  color:var(--muted-foreground);
  font-size:11px;
  font-weight:600;
  letter-spacing:.05em;
  text-transform:uppercase;
}
.linkrow{display:flex;gap:8px}
.linkbox{
  min-width:0;
  height:36px;
  display:flex;
  align-items:center;
  flex:1;
  padding:0 12px;
  border:1px solid var(--input);
  border-radius:var(--radius-md);
  background:var(--secondary);
  font-family:var(--font-mono);
  font-size:12px;
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
  transition:opacity .12s;
}
.linkbox:hover{opacity:.92}
.resultcard.is-deleted .linkbox{
  opacity:.55;
  pointer-events:none;
  text-decoration:line-through;
  text-decoration-color:color-mix(in srgb,var(--muted-foreground) 50%,transparent);
}
.iconbtn{
  width:36px;
  height:36px;
  display:grid;
  place-items:center;
  flex:none;
  border:1px solid var(--border);
  border-radius:var(--radius-md);
  background:transparent;
  color:var(--muted-foreground);
  cursor:pointer;
  transition:background .12s,color .12s,border-color .12s,opacity .12s;
}
.iconbtn:hover{
  background:var(--accent);
  color:var(--foreground);
  border-color:color-mix(in srgb,var(--muted-foreground) 35%,var(--border));
}
.iconbtn:disabled,.iconbtn[aria-disabled="true"]{
  opacity:.45;
  pointer-events:none;
}
.iconbtn svg{width:16px;height:16px}
.result-meta{
  margin-top:16px;
  padding-top:14px;
  border-top:1px solid var(--border);
  display:flex;
  flex-direction:column;
  gap:10px;
}
.meta-row{
  display:flex;
  justify-content:space-between;
  align-items:baseline;
  gap:16px;
  color:var(--muted-foreground);
  font-size:12px;
}
.meta-row b{
  min-width:0;
  color:var(--foreground);
  font-family:var(--font-mono);
  font-weight:500;
  text-align:right;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}
.result-actions{display:flex;gap:10px;margin-top:18px}
.result-actions .btn{flex:none}
.result-status{
  min-height:16px;
  margin-top:12px;
  color:var(--muted-foreground);
  font-size:12px;
  line-height:1.45;
}
.result-status[data-kind="error"],.modal-status[data-kind="error"],.statusline[data-kind="error"]{color:var(--destructive)}
.modal-status[data-kind="warning"],.result-status[data-kind="warning"]{color:#fbbf24}
.overlay{
  position:fixed;
  inset:0;
  z-index:100;
  display:flex;
  align-items:center;
  justify-content:center;
  padding:24px;
  background:rgb(0 0 0 / .62);
  backdrop-filter:blur(2px);
}
.modal{
  width:min(420px,100%);
  border:1px solid var(--border);
  border-radius:var(--radius-lg);
  background:var(--card);
  box-shadow:0 10px 24px rgb(0 0 0 / .45);
}
.modal-head{display:flex;align-items:flex-start;gap:12px;padding:18px 18px 0}
.modal-head .mt{
  min-width:0;
  flex:1;
  margin:0;
  font-size:15px;
  font-weight:600;
  line-height:1.35;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}
.modal-body{display:flex;flex-direction:column;gap:14px;padding:16px 18px 0}
.field label{
  display:block;
  margin-bottom:8px;
  color:var(--muted-foreground);
  font-size:11px;
  font-weight:600;
  letter-spacing:.05em;
  text-transform:uppercase;
}
.field label .opt{
  margin-left:6px;
  color:color-mix(in srgb,var(--muted-foreground) 70%,transparent);
  font-weight:500;
  letter-spacing:.01em;
  text-transform:none;
}
.field input{
  width:100%;
  height:36px;
  padding:0 12px;
  border:1px solid var(--input);
  border-radius:var(--radius-md);
  background:rgb(255 255 255 / .03);
  color:var(--foreground);
  font-size:13px;
  letter-spacing:.01em;
  transition:border-color .12s,box-shadow .12s;
}
.field input::placeholder{color:color-mix(in srgb,var(--muted-foreground) 60%,transparent)}
.field input:focus-visible{
  border-color:var(--ring);
  box-shadow:0 0 0 3px color-mix(in srgb,var(--ring) 50%,transparent);
}
.modal-status{
  color:var(--muted-foreground);
  font-size:12px;
  line-height:1.4;
}
.modal-status:empty{display:none}
.modal-status[data-kind="error"]{color:var(--destructive)}
.modal-note{margin:0;padding:10px 18px 0;color:var(--muted-foreground);font-size:12px;line-height:1.45}
.modal-foot{display:flex;justify-content:flex-end;gap:10px;padding:18px}
.faq{margin-top:auto;padding-top:8px;border-top:1px solid var(--border)}
.faq-title{
  margin:0;
  padding:16px 0 2px;
  color:var(--muted-foreground);
  font-size:11px;
  font-weight:600;
  letter-spacing:.05em;
  text-transform:uppercase;
}
.faq-item{border-bottom:1px solid var(--border)}
.faq-trigger{
  width:100%;
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:16px;
  padding:15px 0;
  border:0;
  background:transparent;
  color:var(--foreground);
  font-size:13px;
  font-weight:500;
  cursor:pointer;
  text-align:left;
  transition:color .12s;
}
.faq-trigger:hover{color:color-mix(in srgb,var(--foreground) 82%,var(--muted-foreground))}
.faq-chevron{
  width:16px;
  height:16px;
  flex:none;
  color:var(--muted-foreground);
  transition:transform .24s cubic-bezier(.16,1,.3,1),color .12s;
}
.faq-trigger:hover .faq-chevron{color:var(--foreground)}
.faq-item.is-open .faq-chevron{transform:rotate(180deg)}
.faq-panel{
  display:grid;
  grid-template-rows:0fr;
  overflow:hidden;
  transition:grid-template-rows .24s cubic-bezier(.16,1,.3,1);
}
.faq-item.is-open .faq-panel{grid-template-rows:1fr}
.faq-answer{
  min-height:0;
  visibility:hidden;
  opacity:0;
  transition:opacity .16s ease,visibility 0s linear .24s;
}
.faq-item.is-open .faq-answer{
  visibility:visible;
  opacity:1;
  transition:opacity .16s ease;
}
.faq-item p{
  margin:0;
  padding:0 0 15px;
  color:var(--muted-foreground);
  font-size:13px;
  line-height:1.5;
}
.faq-item a{color:var(--foreground);text-decoration:underline;text-decoration-color:var(--input);text-underline-offset:3px}
.faq-item a:hover{text-decoration-color:var(--foreground)}
@media (max-width:640px){
  .topnav .lk{display:none}
  .topbar-in{padding:0 18px}
  .content{padding:36px 18px 24px}
  .sessionbar{align-items:flex-start;flex-direction:column;gap:8px}
  .sessionbar .btn{align-self:flex-end}
  .dropstrip{min-height:220px;padding:28px 20px}
  .linkrow{align-items:stretch;flex-wrap:wrap}
  .linkbox{flex-basis:100%}
  .modal-foot{gap:8px}
  .modal-foot .btn,.result-actions .btn{flex:1}
  .result-actions{flex-direction:column}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{transition:none!important;animation:none!important}
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-in">
    <a class="brand" href="https://onorca.dev" aria-label="Orca home">
      <span class="brand-logo" aria-hidden="true">
        <svg viewBox="0 0 318.60232 202.66667" role="img"><g transform="translate(-6.6666669,-70.666669)"><path fill="currentColor" d="${ORCA_LOGO_PATH}"></path></g></svg>
      </span>
      <span class="word">Orca</span><span class="sub">Artifacts Share</span>
    </a>
    <nav class="topnav" aria-label="Orca links">
      <a class="lk" href="https://onorca.dev/download">Download</a>
      <a class="lk" href="https://onorca.dev/docs">Docs</a>
      <a class="ico" href="https://github.com/stablyai/orca" aria-label="GitHub"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23A11.5 11.5 0 0 1 12 5.803c1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.371.823 1.102.823 2.222 0 1.606-.014 2.898-.014 3.293 0 .322.216.694.825.576C20.565 22.092 24 17.595 24 12.297c0-6.627-5.373-12-12-12"></path></svg></a>
      <a class="ico" href="https://x.com/orca_build" aria-label="X"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2H21l-6.52 7.455L22.152 22h-6.01l-4.707-6.17L6.04 22H3.28l6.973-7.97L2 2h6.163l4.255 5.593zM17.276 20.346h1.527L7.334 3.567H5.695z"></path></svg></a>
      <a class="ico" href="https://discord.gg/fzjDKHxv8Q" aria-label="Discord"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.369a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.6 12.6 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.009c.12.099.246.198.373.292a.077.077 0 0 1-.006.127c-.598.349-1.225.645-1.873.892a.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.055c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.029ZM8.02 15.331c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z"></path></svg></a>
    </nav>
  </div>
</header>
<main class="main">
  <div class="content">
    <h1 class="title">Create an artifact share link</h1>
    <p class="subtitle">Upload one HTML or Markdown file. Anyone with the link can open the public viewer.</p>
    <div class="composer" id="authGate">
      <div class="authgate">
        <span class="di" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg></span>
        <h2 class="authgate-title">Sign in to upload</h2>
        <p class="authgate-copy">Use your Orca account to create artifact share links and manage them. Viewing a public link does not require signing in.</p>
        <button class="btn btn-primary" id="signInButton" type="button">Sign in with Orca</button>
        <div class="auth-status" id="authStatus" role="status" aria-live="polite">Checking session…</div>
      </div>
    </div>
    <div class="sessionbar hide" id="sessionBar">
      <div class="session-id">
        <span class="session-avatar" id="sessionAvatar" aria-hidden="true">O</span>
        <span class="session-text">Signed in as <strong id="sessionIdentity"></strong></span>
      </div>
      <button class="btn btn-ghost" id="signOutButton" type="button">Sign out</button>
    </div>
    <form class="hide" id="uploadForm">
      <input class="hide" id="fileInput" type="file" accept=".html,.htm,.md,.markdown,text/html,text/markdown,text/plain">
      <div class="composer" id="composer">
        <div class="row">
          <label class="dropstrip" id="dropstrip" data-active="false" for="fileInput" role="button" tabindex="0" aria-label="Drop a file or browse. HTML or Markdown, up to ${escapeHtml(maxBytesLabel)}">
            <span class="di"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" x2="12" y1="3" y2="15"></line></svg></span>
            <span class="dropcopy">
              <span class="dt">Drop a file here, or <span class="browse">browse</span></span>
              <span class="dm">.html .htm .md .markdown · up to ${escapeHtml(maxBytesLabel)}</span>
            </span>
          </label>
          <div class="filestrip hide" id="filestrip">
            <span class="ext" id="fileExt">HTML</span>
            <span class="info"><span class="fname" id="fileName"></span><span class="fmeta" id="fileMeta"></span></span>
            <button class="icon-btn" id="removeFileButton" type="button" title="Remove" aria-label="Remove file"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"></path></svg></button>
          </div>
        </div>
      </div>
      <div class="statusline" id="status" role="status" aria-live="polite"></div>
      <div class="composer hide" id="resultcard">
        <div class="row">
          <div class="result-head">
            <span class="result-check" id="resultCheck" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg></span>
            <div class="result-heading">
              <p class="result-ready" id="resultReady">Artifact share link ready</p>
              <p class="result-note" id="resultNote">Anyone with the link can view this file. No sign-in required.</p>
            </div>
          </div>
          <div class="result-label">Public viewer link</div>
          <div class="linkrow">
            <a class="linkbox" id="shareLink" href="#" target="_blank" rel="noopener noreferrer"></a>
            <button class="iconbtn" id="copyButton" type="button" title="Copy link" aria-label="Copy link"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg></button>
            <a class="iconbtn" id="openLink" href="#" target="_blank" rel="noopener noreferrer" title="Open link" aria-label="Open link"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" x2="21" y1="14" y2="3"></line></svg></a>
          </div>
          <div class="result-meta">
            <div class="meta-row"><span>Title</span><b id="resultTitleMeta">—</b></div>
            <div class="meta-row"><span>Expires</span><b id="resultExpiry"></b></div>
          </div>
          <div class="result-actions">
            <button class="btn btn-outline" id="anotherButton" type="button">Upload another</button>
            <button class="btn btn-ghost" id="deleteButton" type="button">Delete link</button>
          </div>
          <div class="result-status" id="resultStatus" role="status" aria-live="polite"></div>
        </div>
      </div>
    </form>
    <section class="faq" aria-labelledby="faqTitle">
      <h2 class="faq-title" id="faqTitle">FAQ</h2>
      <div class="faq-item">
        <button class="faq-trigger" type="button" aria-expanded="false" aria-controls="faqPurpose"><span>What is Orca Artifacts Share for?</span><svg class="faq-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg></button>
        <div class="faq-panel" id="faqPurpose"><div class="faq-answer"><p>Agents generate HTML mocks, design docs, and Markdown artifacts. Upload one here to create a link you can share with your team.</p></div></div>
      </div>
      <div class="faq-item">
        <button class="faq-trigger" type="button" aria-expanded="false" aria-controls="faqExpiry"><span>How long do artifacts stay live?</span><svg class="faq-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg></button>
        <div class="faq-panel" id="faqExpiry"><div class="faq-answer"><p>Artifacts expire automatically after ${escapeHtml(ttlLabel)}.</p></div></div>
      </div>
      <div class="faq-item">
        <button class="faq-trigger" type="button" aria-expanded="false" aria-controls="faqPrivacy"><span>Are links private?</span><svg class="faq-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg></button>
        <div class="faq-panel" id="faqPrivacy"><div class="faq-answer"><p>No. Anyone with the link can view the artifact. Creating or deleting a link requires an Orca account. For private links and access controls, <a href="https://www.onorca.dev/enterprise">contact us for enterprise support</a>.</p></div></div>
      </div>
    </section>
  </div>
</main>
<div class="overlay hide" id="overlay">
  <div class="modal" id="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-head">
      <h2 class="mt" id="modalTitle">Share <span id="modalFileName"></span></h2>
      <button class="icon-btn" id="modalClose" type="button" aria-label="Cancel and remove file"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"></path></svg></button>
    </div>
    <div class="modal-body">
      <div class="field">
        <label for="titleInput">Title <span class="opt">(optional)</span></label>
        <input id="titleInput" type="text" maxlength="160" placeholder="Uses the file name by default" autocomplete="off">
      </div>
      <div class="modal-status" id="modalStatus" role="status" aria-live="polite"></div>
    </div>
    <p class="modal-note">Anyone with the link can view this file. The link expires automatically after ${escapeHtml(ttlLabel)}.</p>
    <div class="modal-foot">
      <button class="btn btn-ghost" id="modalCancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="modalCreate" type="button">Create artifact share link</button>
    </div>
  </div>
</div>
${renderArtifactBrowserAuthScript(config)}
<script>
(() => {
  const maxBytes = ${config.artifactMaxBytes}
  const requestTimeoutMs = 20_000
  const q = (selector) => document.querySelector(selector)
  const authGate = q('#authGate')
  const authStatus = q('#authStatus')
  const signInButton = q('#signInButton')
  const signOutButton = q('#signOutButton')
  const sessionBar = q('#sessionBar')
  const sessionIdentity = q('#sessionIdentity')
  const sessionAvatar = q('#sessionAvatar')
  const uploadForm = q('#uploadForm')
  const dropstrip = q('#dropstrip')
  const fileInput = q('#fileInput')
  const filestrip = q('#filestrip')
  const fileExt = q('#fileExt')
  const fileName = q('#fileName')
  const fileMeta = q('#fileMeta')
  const removeFileButton = q('#removeFileButton')
  const status = q('#status')
  const composer = q('#composer')
  const resultcard = q('#resultcard')
  const shareLink = q('#shareLink')
  const openLink = q('#openLink')
  const copyButton = q('#copyButton')
  const anotherButton = q('#anotherButton')
  const deleteButton = q('#deleteButton')
  const overlay = q('#overlay')
  const modalFileName = q('#modalFileName')
  const modalClose = q('#modalClose')
  const modalCancel = q('#modalCancel')
  const modalCreate = q('#modalCreate')
  const modalStatus = q('#modalStatus')
  const titleInput = q('#titleInput')
  const resultReady = q('#resultReady')
  const resultNote = q('#resultNote')
  const resultTitleMeta = q('#resultTitleMeta')
  const resultCheck = q('#resultCheck')
  const resultExpiry = q('#resultExpiry')
  const resultStatus = q('#resultStatus')
  const faqTriggers = Array.from(document.querySelectorAll('.faq-trigger'))
  const copyIcon = copyButton.innerHTML
  const checkIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>'
  const deletedIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"></path></svg>'
  const successIcon = resultCheck.innerHTML
  let selectedFile = null
  let latestShareUrl = ''
  let latestArtifactSlug = ''
  let latestEditToken = ''
  let latestTitle = ''
  let createInFlight = false
  let createIdempotencyKey = ''

  signInButton.disabled = true
  window.orcaShareAuth.initialize().then(showSignedIn).catch((error) => {
    showSignedOut(error instanceof Error ? error.message : 'Sign-in failed.')
  })

  signInButton.addEventListener('click', beginSignIn)
  signOutButton.addEventListener('click', signOut)
  fileInput.addEventListener('change', () => setFile(fileInput.files?.[0] ?? null))
  uploadForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    await shareSelectedFile()
  })
  dropstrip.addEventListener('dragenter', onDragActive)
  dropstrip.addEventListener('dragover', onDragActive)
  dropstrip.addEventListener('dragleave', () => {
    dropstrip.dataset.active = 'false'
  })
  dropstrip.addEventListener('drop', (event) => {
    event.preventDefault()
    dropstrip.dataset.active = 'false'
    setFile(event.dataTransfer?.files?.[0] ?? null)
  })
  dropstrip.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      fileInput.click()
    }
  })
  removeFileButton.addEventListener('click', clearSelectedFile)
  modalClose.addEventListener('click', cancelModal)
  modalCancel.addEventListener('click', cancelModal)
  modalCreate.addEventListener('click', shareSelectedFile)
  titleInput.addEventListener('input', rotateCreateIdempotencyKey)
  titleInput.addEventListener('keydown', submitOnEnter)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !overlay.classList.contains('hide')) {
      event.preventDefault()
      cancelModal()
    }
  })
  copyButton.addEventListener('click', copyShareLink)
  anotherButton.addEventListener('click', resetForm)
  deleteButton.addEventListener('click', deleteLatestArtifact)
  faqTriggers.forEach((trigger) => {
    trigger.addEventListener('click', () => toggleFaq(trigger))
  })

  function onDragActive(event) {
    event.preventDefault()
    dropstrip.dataset.active = 'true'
  }

  async function beginSignIn() {
    signInButton.disabled = true
    setAuthStatus('Opening Orca sign-in...', '')
    try {
      await window.orcaShareAuth.beginSignIn()
    } catch (error) {
      signInButton.disabled = false
      setAuthStatus(error instanceof Error ? error.message : 'Could not start sign-in.', 'error')
    }
  }

  async function signOut() {
    signOutButton.disabled = true
    await window.orcaShareAuth.signOut()
    signOutButton.disabled = false
    resetForm()
    showSignedOut('Signed out.')
  }

  function showSignedIn(session) {
    if (!session) {
      showSignedOut('')
      return
    }
    const cloud = session.cloud ?? {}
    const identity = cloud.displayName || cloud.email || 'Orca user'
    sessionIdentity.textContent = identity
    sessionAvatar.textContent = identityInitial(identity)
    authGate.classList.add('hide')
    sessionBar.classList.remove('hide')
    uploadForm.classList.remove('hide')
    signInButton.disabled = false
    setAuthStatus('', '')
  }

  function showSignedOut(message) {
    authGate.classList.remove('hide')
    sessionBar.classList.add('hide')
    uploadForm.classList.add('hide')
    signInButton.disabled = false
    sessionIdentity.textContent = ''
    sessionAvatar.textContent = 'O'
    setAuthStatus(message, message && message !== 'Signed out.' ? 'error' : '')
  }

  function identityInitial(identity) {
    const cleaned = identity.trim()
    if (!cleaned) {
      return 'O'
    }
    return cleaned.slice(0, 1).toUpperCase()
  }

  function setAuthStatus(message, kind) {
    authStatus.textContent = message
    authStatus.dataset.kind = kind
  }

  function setFile(file) {
    rotateCreateIdempotencyKey()
    hideResult()
    selectedFile = file
    if (!file) {
      clearSelectedFile()
      return
    }

    const contentType = contentTypeForFile(file.name)
    if (!contentType) {
      clearSelectedFile()
      setStatus('Choose an HTML or Markdown file.', 'error')
      return
    }

    if (file.size > maxBytes) {
      clearSelectedFile()
      setStatus('File is larger than ${escapeJs(maxBytesLabel)}.', 'error')
      return
    }

    fileExt.textContent = contentType === 'text/markdown' ? 'MD' : 'HTML'
    fileName.textContent = file.name
    fileMeta.textContent = \`\${formatBytes(file.size)} · \${contentType}\`
    modalFileName.textContent = file.name
    titleInput.value = ''
    dropstrip.classList.add('hide')
    filestrip.classList.remove('hide')
    setStatus('', '')
    setModalStatus('', '')
    openModal()
    warnIfHtmlHasLocalAssets(file, contentType)
  }

  function clearSelectedFile() {
    rotateCreateIdempotencyKey()
    selectedFile = null
    fileInput.value = ''
    dropstrip.classList.remove('hide')
    filestrip.classList.add('hide')
    setModalStatus('', '')
  }

  function resetForm() {
    clearSelectedFile()
    closeModal()
    hideResult()
    titleInput.value = ''
    setStatus('', '')
    dropstrip.focus()
  }

  function openModal() {
    if (!selectedFile) {
      return
    }
    overlay.classList.remove('hide')
    setTimeout(() => titleInput.focus(), 0)
  }

  function closeModal() {
    overlay.classList.add('hide')
  }

  function cancelModal() {
    closeModal()
    clearSelectedFile()
    titleInput.value = ''
  }

  function submitOnEnter(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      shareSelectedFile()
    }
  }

  function toggleFaq(trigger) {
    const item = trigger.closest('.faq-item')
    const isOpen = item.classList.toggle('is-open')
    trigger.setAttribute('aria-expanded', String(isOpen))
  }

  async function shareSelectedFile() {
    if (createInFlight || modalCreate.disabled) {
      return
    }

    if (!selectedFile) {
      setStatus('Choose a file first.', 'error')
      return
    }

    const contentType = contentTypeForFile(selectedFile.name)
    if (!contentType) {
      setModalStatus('Choose an HTML or Markdown file.', 'error')
      return
    }

    createInFlight = true
    modalCreate.disabled = true
    modalCreate.textContent = 'Uploading...'
    setModalStatus('Uploading...', '')
    try {
      const token = await window.orcaShareAuth.accessToken()
      if (!token) {
        closeModal()
        showSignedOut('Your Orca session expired. Sign in again.')
        return
      }
      const content = await selectedFile.text()
      const assetWarning = localAssetWarning(contentType, content)
      const response = await fetchWithTimeout('/v1/artifacts', {
        method: 'POST',
        headers: writeHeaders(token, currentCreateIdempotencyKey()),
        body: JSON.stringify({
          content,
          contentType,
          fileName: selectedFile.name,
          title: titleInput.value.trim() || titleFromFileName(selectedFile.name)
        })
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(uploadErrorMessage(response.status, body))
      }
      showResult(body)
      rotateCreateIdempotencyKey()
      if (assetWarning) {
        setResultStatus(assetWarning, 'warning')
      }
      closeModal()
    } catch (error) {
      setModalStatus(error instanceof Error ? error.message : 'Upload failed.', 'error')
    } finally {
      createInFlight = false
      modalCreate.disabled = false
      modalCreate.textContent = 'Create artifact share link'
    }
  }

  function currentCreateIdempotencyKey() {
    createIdempotencyKey ||= crypto.randomUUID()
    return createIdempotencyKey
  }

  function rotateCreateIdempotencyKey() {
    createIdempotencyKey = ''
  }

  function writeHeaders(token, idempotencyKey) {
    return {
      'content-type': 'application/json',
      authorization: \`Bearer \${token}\`,
      'idempotency-key': idempotencyKey
    }
  }

  function showResult(body) {
    const artifact = body.artifact ?? {}
    if (typeof body.shareUrl !== 'string' || body.shareUrl.length === 0) {
      throw new Error('Upload succeeded but did not return an artifact share link.')
    }
    if (typeof artifact.slug !== 'string' || artifact.slug.length === 0) {
      throw new Error('Upload succeeded but did not return an artifact id.')
    }
    latestShareUrl = body.shareUrl
    latestArtifactSlug = artifact.slug
    latestEditToken = typeof body.editToken === 'string' ? body.editToken : ''
    latestTitle =
      (typeof artifact.title === 'string' && artifact.title.trim()) ||
      (typeof artifact.originalFileName === 'string' && artifact.originalFileName.trim()) ||
      (selectedFile?.name ? titleFromFileName(selectedFile.name) : 'Shared artifact')
    resultcard.classList.remove('is-deleted')
    resultReady.textContent = 'Artifact share link ready'
    resultNote.textContent = 'Anyone with the link can view this file. No sign-in required.'
    resultCheck.innerHTML = successIcon
    resultTitleMeta.textContent = latestTitle
    resultExpiry.textContent = formatRelativeExpiry(artifact.expiresAt)
    shareLink.href = body.shareUrl
    shareLink.textContent = body.shareUrl
    shareLink.removeAttribute('aria-disabled')
    openLink.href = body.shareUrl
    openLink.removeAttribute('aria-disabled')
    copyButton.disabled = false
    setResultStatus('Artifact share link created.', '')
    deleteButton.disabled = latestEditToken.length === 0
    deleteButton.textContent = 'Delete link'
    composer.classList.add('hide')
    status.classList.add('hide')
    resultcard.classList.remove('hide')
  }

  function hideResult() {
    latestShareUrl = ''
    latestArtifactSlug = ''
    latestEditToken = ''
    latestTitle = ''
    resultcard.classList.add('hide')
    resultcard.classList.remove('is-deleted')
    composer.classList.remove('hide')
    status.classList.remove('hide')
    shareLink.href = '#'
    shareLink.textContent = ''
    shareLink.removeAttribute('aria-disabled')
    openLink.href = '#'
    openLink.removeAttribute('aria-disabled')
    copyButton.disabled = false
    resultReady.textContent = 'Artifact share link ready'
    resultNote.textContent = 'Anyone with the link can view this file. No sign-in required.'
    resultCheck.innerHTML = successIcon
    resultTitleMeta.textContent = '—'
    resultExpiry.textContent = ''
    setResultStatus('', '')
    deleteButton.disabled = false
    deleteButton.textContent = 'Delete link'
  }

  function setStatus(message, kind) {
    status.textContent = message
    status.dataset.kind = kind
  }

  function setModalStatus(message, kind) {
    modalStatus.textContent = message
    modalStatus.dataset.kind = kind
  }

  function setResultStatus(message, kind) {
    resultStatus.textContent = message
    resultStatus.dataset.kind = kind
  }

  async function copyShareLink() {
    if (!latestShareUrl) {
      return
    }
    await copyText(latestShareUrl)
    setResultStatus('Copied link.', '')
    copyButton.innerHTML = checkIcon
    copyButton.style.color = 'var(--success)'
    setTimeout(() => {
      copyButton.innerHTML = copyIcon
      copyButton.style.color = ''
    }, 1200)
  }

  async function deleteLatestArtifact() {
    if (!latestArtifactSlug || !latestEditToken || deleteButton.disabled) {
      return
    }
    if (!confirm('Delete this artifact share link? Anyone with the URL will no longer be able to open it.')) {
      return
    }
    deleteButton.disabled = true
    deleteButton.textContent = 'Deleting…'
    setResultStatus('Deleting artifact share link…', '')
    try {
      const token = await window.orcaShareAuth.accessToken()
      if (!token) {
        showSignedOut('Your Orca session expired. Sign in again.')
        return
      }
      const response = await fetchWithTimeout(\`/v1/artifacts/\${encodeURIComponent(latestArtifactSlug)}\`, {
        method: 'DELETE',
        headers: {
          ...writeHeaders(token),
          'x-orca-edit-token': latestEditToken
        }
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        throw new Error(uploadErrorMessage(response.status, body))
      }
      latestShareUrl = ''
      latestEditToken = ''
      resultcard.classList.add('is-deleted')
      resultReady.textContent = 'Artifact share link deleted'
      resultNote.textContent = 'This public viewer link no longer works.'
      resultCheck.innerHTML = deletedIcon
      shareLink.removeAttribute('href')
      shareLink.setAttribute('aria-disabled', 'true')
      openLink.removeAttribute('href')
      openLink.setAttribute('aria-disabled', 'true')
      copyButton.disabled = true
      deleteButton.textContent = 'Deleted'
      setResultStatus('Artifact share link deleted.', '')
    } catch (error) {
      deleteButton.disabled = false
      deleteButton.textContent = 'Delete link'
      setResultStatus(error instanceof Error ? error.message : 'Delete failed.', 'error')
    }
  }

  async function copyText(value) {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch {
      const textarea = document.createElement('textarea')
      textarea.value = value
      textarea.setAttribute('readonly', '')
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.append(textarea)
      textarea.select()
      document.execCommand('copy')
      textarea.remove()
    }
  }

  async function fetchWithTimeout(input, init) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), requestTimeoutMs)
    try {
      return await fetch(input, { ...init, signal: controller.signal })
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error('Request timed out. Try again.')
      }
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }

  function contentTypeForFile(name) {
    const lower = name.toLowerCase()
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
      return 'text/markdown'
    }
    if (lower.endsWith('.html') || lower.endsWith('.htm')) {
      return 'text/html'
    }
    return null
  }

  function warnIfHtmlHasLocalAssets(file, contentType) {
    if (contentType !== 'text/html') {
      return
    }
    const warningFile = file
    warningFile.text().then((content) => {
      if (selectedFile === warningFile) {
        const warning = localAssetWarning(contentType, content)
        if (warning) {
          setModalStatus(warning, 'warning')
        }
      }
    }).catch(() => {})
  }

  function localAssetWarning(contentType, content) {
    if (contentType !== 'text/html' || !hasRelativeAssetReference(content)) {
      return ''
    }
    return 'This HTML references local assets. V1 uploads only this file, so those assets may not load.'
  }

  function hasRelativeAssetReference(content) {
    const assetPattern = /\\b(?:src|href|poster)\\s*=\\s*["']([^"'#][^"']*)["']/gi
    let match
    while ((match = assetPattern.exec(content))) {
      const value = match[1].trim()
      if (isRelativeAssetUrl(value)) {
        return true
      }
    }
    return false
  }

  function isRelativeAssetUrl(value) {
    return (
      value.length > 0 &&
      !value.startsWith('/') &&
      !value.startsWith('data:') &&
      !value.startsWith('blob:') &&
      !value.startsWith('mailto:') &&
      !value.startsWith('tel:') &&
      !/^[a-z][a-z0-9+.-]*:/i.test(value)
    )
  }

  function uploadErrorMessage(statusCode, body) {
    const code = typeof body.code === 'string' ? body.code : ''
    if (statusCode === 401) {
      return 'Your Orca session expired. Sign in again.'
    }
    if (statusCode === 413) {
      return 'File is larger than ${escapeJs(maxBytesLabel)}.'
    }
    if (statusCode === 415 || code === 'unsupported_artifact_type') {
      return 'Choose an HTML or Markdown file.'
    }
    if (statusCode === 429) {
      return 'Too many attempts. Please wait a bit and try again.'
    }
    return typeof body.message === 'string' ? body.message : 'Upload failed.'
  }

  function titleFromFileName(name) {
    return name.replace(/\\.(html?|markdown|md)$/i, '').replace(/[-_]+/g, ' ').trim() || name
  }

  function formatRelativeExpiry(expiresAt) {
    const expiresAtMs = Date.parse(expiresAt)
    if (!Number.isFinite(expiresAtMs)) {
      return 'soon'
    }
    const totalMinutes = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 60000))
    if (totalMinutes <= 0) {
      return 'now'
    }
    const days = Math.floor(totalMinutes / 1440)
    const hours = Math.floor((totalMinutes % 1440) / 60)
    const minutes = totalMinutes % 60
    const parts = []
    if (days > 0) parts.push(\`\${days}d\`)
    if (hours > 0) parts.push(\`\${hours}h\`)
    if (minutes > 0) parts.push(\`\${minutes}min\`)
    return \`in \${parts.slice(0, 2).join(' ')}\`
  }

  function formatBytes(bytes) {
    if (bytes < 1024) {
      return \`\${bytes} B\`
    }
    const units = ['KiB', 'MiB', 'GiB']
    let value = bytes / 1024
    let unitIndex = 0
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024
      unitIndex += 1
    }
    return \`\${value.toFixed(value >= 10 ? 0 : 1)} \${units[unitIndex]}\`
  }
})()
</script>
</body>
</html>`
}

export function uploadPageContentSecurityPolicy(config: ApiConfig): string {
  return [
    "default-src 'none'",
    "base-uri 'none'",
    `connect-src 'self' ${new URL(config.authBaseUrl).origin}`,
    "img-src 'self' data: https://www.onorca.dev",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "form-action 'none'",
    "frame-ancestors 'none'"
  ].join('; ')
}

export function isShareHost(
  hostHeader: string | undefined,
  shareBaseUrl: string,
  shareHostAliases: readonly string[] = []
): boolean {
  if (!hostHeader) {
    return false
  }

  const normalizedHost = normalizeHost(hostHeader)
  return shareHosts(shareBaseUrl, shareHostAliases).some((host) => normalizedHost === host)
}

function shareHosts(shareBaseUrl: string, shareHostAliases: readonly string[]): string[] {
  return [
    normalizeHost(new URL(shareBaseUrl).host),
    ...shareHostAliases.map((host) => normalizeHost(hostFromAlias(host)))
  ]
}

function hostFromAlias(alias: string): string {
  if (alias.includes('://')) {
    return new URL(alias).host
  }
  return alias
}

function normalizeHost(host: string): string {
  return host.trim().toLowerCase()
}

function formatTtlLabel(ttlHours: number): string {
  if (ttlHours % 24 === 0) {
    const days = ttlHours / 24
    return `${days} ${days === 1 ? 'day' : 'days'}`
  }

  return `${ttlHours} ${ttlHours === 1 ? 'hour' : 'hours'}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }

  const units = ['KiB', 'MiB', 'GiB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function escapeJs(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n')
}
