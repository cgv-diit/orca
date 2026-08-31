import type { PublicArtifactMetadata } from '../artifacts/artifact-metadata.js'

const ORCA_LOGO_PATH =
  'm 177.81311,248.33334 c 23.82304,-41.29793 40.54045,-66.84626 49.51207,-75.66667 6.81685,-6.70196 10.07373,-8.7374 20.07265,-12.54475 34.57822,-13.16655 61.04674,-26.78733 72.37222,-37.24295 9.62924,-8.88966 9.34286,-9.01142 -23.43671,-9.964 -35.71756,-1.03796 -43.72989,0.42119 -62.17546,11.323 -16.72118,9.88265 -34.20103,30.11225 -42.74704,49.47157 -2.57353,5.82985 -14.81294,44.3056 -27.96399,87.90747 -2.86036,9.48343 -3.02466,11.71633 -0.86213,11.71633 0.44382,0 7.29659,-11.25 15.22839,-25 z m -65.14644,-8.32267 C 120,239.3326 130.5,237.50979 136,235.95998 c 5.5,-1.5498 12.25,-3.13783 15,-3.52895 2.75,-0.39111 5,-0.95485 5,-1.25275 0,-0.29789 2.15135,-7.58487 4.78078,-16.19328 8.49209,-27.80201 12.21334,-40.41629 21.13747,-71.65166 4.81891,-16.86667 11.23502,-39.185 14.25802,-49.596301 5.12803,-17.66103 5.74763,-23.07037 2.64253,-23.07037 -1.84887,0 -4.07048,6.908293 -16.72243,52.000001 -21.78975,77.65896 -20.80806,74.74393 -26.84794,79.72251 -7.5925,6.25838 -25.03916,14.82524 -36.10856,17.73044 -17.0947,4.48656 -33.410599,3.86724 -53.116765,-2.01622 -18.569242,-5.54403 -23.142662,-5.80284 -33.639754,-1.9037 -5.875424,2.18242 -9.864152,5.04363 -16.716684,11.99127 -4.95,5.0187 -9.0000001,10.02884 -9.0000001,11.13364 0,1.75174 5.9276921,2.00299 46.3333351,1.96383 25.483334,-0.0247 52.333338,-0.59969 59.666668,-1.27777 z M 252.69513,104.63708 c 12.18267,-3.48651 15.77304,-7.895503 9.63821,-11.835773 -10.19296,-6.546726 -36.19849,-1.77301 -41.19436,7.561863 -1.2556,2.3461 -0.98698,3.2037 1.68353,5.375 2.69471,2.19098 4.59991,2.47691 12.53928,1.88189 5.14899,-0.3859 12.94899,-1.72824 17.33334,-2.98298 z'

export function renderViewerPage(
  metadata: PublicArtifactMetadata,
  usercontentBaseUrl: string,
  options: { readonly embedded?: boolean } = {}
): string {
  const title = escapeHtml(metadata.title ?? metadata.originalFileName ?? 'Shared Orca artifact')
  const iframeSrc = artifactContentUrl(usercontentBaseUrl, metadata.slug)
  const expiryLabel = formatRelativeExpiry(metadata.expiresAt)
  const fileHint = metadata.originalFileName
    ? escapeHtml(metadata.originalFileName)
    : metadata.sourceContentType === 'text/markdown'
      ? 'Markdown'
      : 'HTML'

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="icon" href="https://www.onorca.dev/favicon.ico" sizes="any">
<style>
:root{
  color-scheme:dark;
  --background:#0a0a0a;
  --foreground:#fafafa;
  --card:#171717;
  --primary:#e5e5e5;
  --primary-foreground:#171717;
  --secondary:#262626;
  --muted-foreground:#a1a1a1;
  --accent:#404040;
  --border:rgb(255 255 255 / 0.07);
  --input:rgb(255 255 255 / 0.15);
  --ring:#737373;
  --radius:0.625rem;
  --radius-sm:calc(var(--radius)*0.6);
  --radius-md:calc(var(--radius)*0.8);
  --font-sans:"Geist",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
  --font-mono:"SF Mono",SFMono-Regular,ui-monospace,Menlo,Consolas,monospace;
}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{
  background:var(--background);
  color:var(--foreground);
  font-family:var(--font-sans);
  font-size:14px;
  letter-spacing:.01em;
  -webkit-font-smoothing:antialiased;
}
button{font:inherit}
button:disabled{cursor:default;opacity:.65}
a{color:inherit;text-decoration:none}
:focus-visible{outline:none;box-shadow:0 0 0 2px var(--background),0 0 0 4px var(--ring)}
.shell{height:100%;display:grid;grid-template-rows:auto 1fr}
.shell.embedded{grid-template-rows:1fr}
.shell.embedded .topbar{display:none}
.topbar{
  z-index:20;
  border-bottom:1px solid var(--border);
  background:color-mix(in srgb,var(--background) 92%,transparent);
  backdrop-filter:blur(12px);
}
.topbar-in{
  min-height:48px;
  padding:8px 14px;
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:14px;
}
.brand-block{display:flex;align-items:center;gap:14px;min-width:0}
.brand{
  display:flex;
  align-items:center;
  gap:8px;
  flex:none;
}
.brand-logo{
  width:24px;
  height:18px;
  display:grid;
  place-items:center;
  color:var(--foreground);
}
.brand-logo svg{display:block;width:24px;height:16px}
.brand .word{font-weight:600;font-size:13px}
.brand .sub{margin-left:2px;color:var(--muted-foreground);font-size:13px}
.divider{
  width:1px;
  height:18px;
  flex:none;
  background:var(--border);
}
.title-wrap{min-width:0}
h1{
  margin:0;
  font-size:13px;
  font-weight:600;
  line-height:1.3;
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
}
.filehint{
  margin-top:2px;
  color:var(--muted-foreground);
  font-family:var(--font-mono);
  font-size:11px;
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
}
.actions{
  display:flex;
  align-items:center;
  justify-content:flex-end;
  gap:10px;
  flex:none;
}
.meta{
  color:var(--muted-foreground);
  font-size:12px;
  white-space:nowrap;
}
.report{
  height:30px;
  padding:0 11px;
  border:1px solid var(--border);
  border-radius:var(--radius-md);
  background:transparent;
  color:var(--muted-foreground);
  font-size:12px;
  font-weight:500;
  cursor:pointer;
  transition:background .12s,border-color .12s,color .12s;
}
.report:hover:not(:disabled){
  background:var(--accent);
  border-color:color-mix(in srgb,var(--muted-foreground) 35%,var(--border));
  color:var(--foreground);
}
.frame-wrap{
  position:relative;
  min-height:0;
  background:#fff;
}
iframe{
  display:block;
  width:100%;
  height:100%;
  border:0;
  background:#fff;
}
@media (max-width:720px){
  .topbar-in{
    align-items:flex-start;
    flex-direction:column;
    gap:10px;
    padding:10px 12px;
  }
  .brand-block{width:100%}
  .actions{
    width:100%;
    justify-content:space-between;
    flex-wrap:wrap;
    gap:8px;
  }
  .meta{white-space:normal}
  .divider{display:none}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{transition:none!important}
}
</style>
</head>
<body>
<div class="shell${options.embedded ? ' embedded' : ''}">
<header class="topbar">
  <div class="topbar-in">
    <div class="brand-block">
      <a class="brand" href="https://onorca.dev" aria-label="Orca home">
        <span class="brand-logo" aria-hidden="true">
          <svg viewBox="0 0 318.60232 202.66667" role="img"><g transform="translate(-6.6666669,-70.666669)"><path fill="currentColor" d="${ORCA_LOGO_PATH}"></path></g></svg>
        </span>
        <span class="word">Orca</span><span class="sub">Artifacts Share</span>
      </a>
      <span class="divider" aria-hidden="true"></span>
      <div class="title-wrap">
        <h1>${title}</h1>
        <div class="filehint">${fileHint}</div>
      </div>
    </div>
    <div class="actions">
      <div class="meta">Expires ${escapeHtml(expiryLabel)}</div>
      <button class="report" id="reportButton" type="button">Report</button>
    </div>
  </div>
</header>
<div class="frame-wrap">
  <iframe sandbox="allow-downloads allow-forms allow-modals allow-popups allow-scripts" src="${escapeHtml(iframeSrc)}" title="${title}"></iframe>
</div>
</div>
<script>
(() => {
  const reportButton = document.querySelector('#reportButton')
  reportButton?.addEventListener('click', async () => {
    if (reportButton.disabled) {
      return
    }
    reportButton.disabled = true
    reportButton.textContent = 'Reporting…'
    try {
      const response = await fetch('/v1/artifacts/${encodeURIComponent(metadata.slug)}/report', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'viewer_report' })
      })
      reportButton.textContent = response.ok ? 'Reported' : 'Report failed'
    } catch {
      reportButton.textContent = 'Report failed'
    }
  })
})()
</script>
</body>
</html>`
}

export type ViewerStatusKind = 'deleted' | 'not_found' | 'expired'

export function renderViewerStatusPage(
  kind: ViewerStatusKind,
  options: { readonly ttlHours?: number } = {}
): string {
  const copy = viewerStatusCopy(kind)
  const ttlLabel = formatTtlLabel(options.ttlHours ?? 30 * 24)

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(copy.title)} · Orca Artifacts Share</title>
<link rel="icon" href="https://www.onorca.dev/favicon.ico" sizes="any">
<style>
:root{
  color-scheme:dark;
  --background:#0a0a0a;
  --foreground:#fafafa;
  --card:#171717;
  --primary:#e5e5e5;
  --primary-foreground:#171717;
  --secondary:#262626;
  --muted-foreground:#a1a1a1;
  --accent:#404040;
  --border:rgb(255 255 255 / 0.07);
  --input:rgb(255 255 255 / 0.15);
  --ring:#737373;
  --radius:0.625rem;
  --radius-sm:calc(var(--radius)*0.6);
  --radius-md:calc(var(--radius)*0.8);
  --radius-lg:var(--radius);
  --font-sans:"Geist",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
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
  letter-spacing:.01em;
  -webkit-font-smoothing:antialiased;
}
button{font:inherit}
a{color:inherit;text-decoration:none}
:focus-visible{outline:none;box-shadow:0 0 0 2px var(--background),0 0 0 4px var(--ring)}
.topbar{
  height:48px;
  border-bottom:1px solid var(--border);
  background:color-mix(in srgb,var(--background) 92%,transparent);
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
.brand-logo{width:24px;height:18px;display:grid;place-items:center;color:var(--foreground);flex:none}
.brand-logo svg{display:block;width:24px;height:16px}
.brand .word{font-weight:600;font-size:13px}
.brand .sub{margin-left:2px;color:var(--muted-foreground);font-size:13px}
.topnav{display:flex;align-items:center;gap:4px;flex:none}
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
.card{
  margin:auto 0;
  padding:32px 28px;
  border:1px solid var(--border);
  border-radius:var(--radius-lg);
  background:var(--card);
  text-align:center;
}
.icon{
  width:48px;
  height:48px;
  display:grid;
  place-items:center;
  margin:0 auto 16px;
  border:1px solid var(--border);
  border-radius:var(--radius-md);
  background:var(--secondary);
  color:var(--muted-foreground);
}
.icon svg{width:22px;height:22px}
.card h1{margin:0 0 8px;font-size:16px;font-weight:600;line-height:1.35}
.card p{margin:0 0 22px;color:var(--muted-foreground);font-size:13px;line-height:1.5}
.btn{
  height:34px;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  padding:0 14px;
  border-radius:var(--radius-md);
  background:var(--primary);
  color:var(--primary-foreground);
  font-size:13px;
  font-weight:500;
  transition:background .12s;
}
.btn:hover{background:#fff}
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
  .card{padding:28px 22px}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{transition:none!important}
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
    <div class="card">
      <div class="icon" aria-hidden="true">${copy.icon}</div>
      <h1>${escapeHtml(copy.title)}</h1>
      <p>${escapeHtml(copy.body)}</p>
      <a class="btn" href="/">Back to Orca Artifacts Share</a>
    </div>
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
<script>
(() => {
  document.querySelectorAll('.faq-trigger').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const item = trigger.closest('.faq-item')
      const isOpen = item.classList.toggle('is-open')
      trigger.setAttribute('aria-expanded', String(isOpen))
    })
  })
})()
</script>
</body>
</html>`
}

function formatTtlLabel(ttlHours: number): string {
  if (ttlHours % 24 === 0) {
    const days = ttlHours / 24
    return `${days} ${days === 1 ? 'day' : 'days'}`
  }
  return `${ttlHours} ${ttlHours === 1 ? 'hour' : 'hours'}`
}

function viewerStatusCopy(kind: ViewerStatusKind): {
  readonly title: string
  readonly body: string
  readonly icon: string
} {
  const trashIcon =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"></path><line x1="10" x2="10" y1="11" y2="17"></line><line x1="14" x2="14" y1="11" y2="17"></line></svg>'
  const searchIcon =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.3-4.3"></path></svg>'
  const clockIcon =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M12 6v6l4 2"></path></svg>'

  if (kind === 'deleted') {
    return {
      title: 'This artifact share link was deleted',
      body: 'The artifact is no longer available. Ask the owner for a new link if you still need it.',
      icon: trashIcon
    }
  }
  if (kind === 'expired') {
    return {
      title: 'This artifact share link expired',
      body: 'Shared artifacts expire automatically. Ask the owner to upload again for a fresh link.',
      icon: clockIcon
    }
  }
  return {
    title: 'Artifact share link not found',
    body: 'This link may be wrong, incomplete, or no longer exist.',
    icon: searchIcon
  }
}

export function viewerStatusKindFromCode(code: string): ViewerStatusKind | null {
  if (code === 'artifact_deleted') {
    return 'deleted'
  }
  if (code === 'artifact_expired') {
    return 'expired'
  }
  if (code === 'artifact_not_found') {
    return 'not_found'
  }
  return null
}

export function formatRelativeExpiry(expiresAt: string, now = new Date()): string {
  const expiresAtMs = Date.parse(expiresAt)
  if (!Number.isFinite(expiresAtMs)) {
    return 'soon'
  }

  const totalMinutes = Math.max(0, Math.ceil((expiresAtMs - now.getTime()) / 60_000))
  if (totalMinutes <= 0) {
    return 'now'
  }

  const days = Math.floor(totalMinutes / (24 * 60))
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60)
  const minutes = totalMinutes % 60
  const parts: string[] = []

  if (days > 0) {
    parts.push(`${days}d`)
  }
  if (hours > 0) {
    parts.push(`${hours}h`)
  }
  if (minutes > 0) {
    parts.push(`${minutes}min`)
  }

  return `in ${parts.slice(0, 2).join(' ')}`
}

export function artifactContentUrl(usercontentBaseUrl: string, slug: string): string {
  return `${usercontentBaseUrl.replace(/\/$/, '')}/usercontent/${encodeURIComponent(slug)}/artifact.html`
}

export function usercontentFrameSource(usercontentBaseUrl: string): string {
  return new URL(usercontentBaseUrl).origin
}

export function shareFrameAncestors(
  shareBaseUrl: string,
  shareHostAliases: readonly string[] = []
): string {
  const base = new URL(shareBaseUrl)
  const origins = [
    base.origin,
    ...shareHostAliases.map((alias) => originFromShareAlias(alias, base.protocol))
  ]
  return Array.from(new Set(origins)).join(' ')
}

function originFromShareAlias(alias: string, fallbackProtocol: string): string {
  if (alias.includes('://')) {
    return new URL(alias).origin
  }
  return `${fallbackProtocol}//${alias}`
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
