const SKILL_SHARE_LANDING_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "style-src 'unsafe-inline'"
].join('; ')

const ORCA_LOGO_PATH =
  'm 177.81311,248.33334 c 23.82304,-41.29793 40.54045,-66.84626 49.51207,-75.66667 6.81685,-6.70196 10.07373,-8.7374 20.07265,-12.54475 34.57822,-13.16655 61.04674,-26.78733 72.37222,-37.24295 9.62924,-8.88966 9.34286,-9.01142 -23.43671,-9.964 -35.71756,-1.03796 -43.72989,0.42119 -62.17546,11.323 -16.72118,9.88265 -34.20103,30.11225 -42.74704,49.47157 -2.57353,5.82985 -14.81294,44.3056 -27.96399,87.90747 -2.86036,9.48343 -3.02466,11.71633 -0.86213,11.71633 0.44382,0 7.29659,-11.25 15.22839,-25 z m -65.14644,-8.32267 C 120,239.3326 130.5,237.50979 136,235.95998 c 5.5,-1.5498 12.25,-3.13783 15,-3.52895 2.75,-0.39111 5,-0.95485 5,-1.25275 0,-0.29789 2.15135,-7.58487 4.78078,-16.19328 8.49209,-27.80201 12.21334,-40.41629 21.13747,-71.65166 4.81891,-16.86667 11.23502,-39.185 14.25802,-49.596301 5.12803,-17.66103 5.74763,-23.07037 2.64253,-23.07037 -1.84887,0 -4.07048,6.908293 -16.72243,52.000001 -21.78975,77.65896 -20.80806,74.74393 -26.84794,79.72251 -7.5925,6.25838 -25.03916,14.82524 -36.10856,17.73044 -17.0947,4.48656 -33.410599,3.86724 -53.116765,-2.01622 -18.569242,-5.54403 -23.142662,-5.80284 -33.639754,-1.9037 -5.875424,2.18242 -9.864152,5.04363 -16.716684,11.99127 -4.95,5.0187 -9.0000001,10.02884 -9.0000001,11.13364 0,1.75174 5.9276921,2.00299 46.3333351,1.96383 25.483334,-0.0247 52.333338,-0.59969 59.666668,-1.27777 z M 252.69513,104.63708 c 12.18267,-3.48651 15.77304,-7.895503 9.63821,-11.835773 -10.19296,-6.546726 -36.19849,-1.77301 -41.19436,7.561863 -1.2556,2.3461 -0.98698,3.2037 1.68353,5.375 2.69471,2.19098 4.59991,2.47691 12.53928,1.88189 5.14899,-0.3859 12.94899,-1.72824 17.33334,-2.98298 z'

export function skillShareLandingContentSecurityPolicy(): string {
  return SKILL_SHARE_LANDING_CSP
}

export function renderSkillShareLandingPage(shareId: string): string {
  const deepLink = `orca://skills/share/${encodeURIComponent(shareId)}`
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>Install shared skills in Orca</title>
  <style>
    :root {
      color-scheme: light;
      --background: #fff;
      --foreground: #0a0a0a;
      --primary: #171717;
      --primary-foreground: #fafafa;
      --muted-foreground: #737373;
      --border: #e5e5e5;
      --ring: #737373;
      --radius: 0.625rem;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        color-scheme: dark;
        --background: #0a0a0a;
        --foreground: #fafafa;
        --primary: #e5e5e5;
        --primary-foreground: #171717;
        --muted-foreground: #a1a1a1;
        --border: rgb(255 255 255 / 0.07);
        --ring: #737373;
      }
    }
    * { box-sizing: border-box; }
    body {
      min-height: 100vh;
      margin: 0;
      display: grid;
      place-items: center;
      background: var(--background);
      color: var(--foreground);
      font-family: "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      letter-spacing: 0.01em;
      -webkit-font-smoothing: antialiased;
    }
    main {
      width: min(440px, calc(100% - 48px));
      padding: 48px 0;
      text-align: center;
    }
    .brand {
      margin-bottom: 36px;
      display: inline-flex;
      align-items: center;
      gap: 9px;
      color: var(--foreground);
      font-size: 14px;
      font-weight: 650;
    }
    .brand svg { width: 30px; height: 20px; }
    h1 {
      margin: 0;
      font-size: 28px;
      font-weight: 650;
      line-height: 1.2;
      letter-spacing: -0.02em;
    }
    .description {
      margin: 12px auto 0;
      max-width: 390px;
      color: var(--muted-foreground);
      font-size: 15px;
      line-height: 1.5;
    }
    .action {
      min-width: 142px;
      height: 40px;
      margin-top: 28px;
      padding: 0 18px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 1px solid var(--primary);
      border-radius: calc(var(--radius) * 0.8);
      background: var(--primary);
      color: var(--primary-foreground);
      font-size: 14px;
      font-weight: 600;
      text-decoration: none;
    }
    .action:hover { opacity: 0.9; }
    a:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2px var(--background), 0 0 0 4px var(--ring);
    }
    .fallback {
      margin: 18px auto 0;
      color: var(--muted-foreground);
      font-size: 13px;
      line-height: 1.5;
    }
    .fallback a {
      color: var(--foreground);
      text-decoration: underline;
      text-decoration-color: var(--border);
      text-underline-offset: 3px;
    }
    .fallback a:hover { text-decoration-color: var(--foreground); }
    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; }
    }
  </style>
</head>
<body>
  <main>
    <div class="brand" aria-label="Orca">
      <svg viewBox="0 0 318.60232 202.66667" aria-hidden="true"><g transform="translate(-6.6666669,-70.666669)"><path fill="currentColor" d="${ORCA_LOGO_PATH}"></path></g></svg>
      <span>Orca</span>
    </div>
    <h1>Open this skill bundle in Orca</h1>
    <p class="description">Review the included skills and choose where to install them before anything changes.</p>
    <a class="action" href="${deepLink}">Open in Orca</a>
    <p class="fallback">Orca did not open? <a href="https://onorca.dev/download">Download Orca</a>, then return to this link.</p>
  </main>
</body>
</html>`
}
