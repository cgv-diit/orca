import { marked } from 'marked'

const HTML_EXTENSIONS = new Set(['.html', '.htm'])
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown'])
const HTML_CONTENT_TYPES = new Set(['text/html', 'application/xhtml+xml'])
const MARKDOWN_CONTENT_TYPES = new Set(['text/markdown', 'text/x-markdown', 'text/plain'])

export type ArtifactSourceKind = 'html' | 'markdown'

export type ArtifactSource = {
  readonly kind: ArtifactSourceKind
  readonly sourceContentType: 'text/html' | 'text/markdown'
}

export type RenderedArtifact = {
  readonly html: string
  readonly sourceContentType: string
}

export function renderArtifactContent(
  content: string,
  source: ArtifactSource
): RenderedArtifact {
  if (source.kind === 'html') {
    return { html: content, sourceContentType: source.sourceContentType }
  }

  const renderedMarkdown = marked.parse(content, { async: false })
  return {
    html: wrapRenderedDocument(String(renderedMarkdown)),
    sourceContentType: source.sourceContentType
  }
}

export function resolveArtifactSource(
  contentType: string | undefined,
  fileName: string | null
): ArtifactSource | null {
  const extensionKind = sourceKindFromFileName(fileName)
  const contentTypeKind = sourceKindFromContentType(contentType)

  if (extensionKind?.valid === false || contentTypeKind?.valid === false) {
    return null
  }

  const kind = extensionKind?.kind ?? contentTypeKind?.kind
  if (!kind) {
    return null
  }

  if (extensionKind?.kind && contentTypeKind?.kind && extensionKind.kind !== contentTypeKind.kind) {
    return null
  }

  return {
    kind,
    sourceContentType: kind === 'html' ? 'text/html' : 'text/markdown'
  }
}

export function supportedArtifactTypesLabel(): string {
  return '.html, .htm, .md, or .markdown'
}

function sourceKindFromFileName(
  fileName: string | null
): { readonly valid: true; readonly kind: ArtifactSourceKind } | { readonly valid: false } | null {
  const normalized = fileName?.trim().toLowerCase()
  if (!normalized) {
    return null
  }

  const extension = extensionFromFileName(normalized)
  if (HTML_EXTENSIONS.has(extension)) {
    return { valid: true, kind: 'html' }
  }
  if (MARKDOWN_EXTENSIONS.has(extension)) {
    return { valid: true, kind: 'markdown' }
  }
  return { valid: false }
}

function sourceKindFromContentType(
  contentType: string | undefined
): { readonly valid: true; readonly kind: ArtifactSourceKind } | { readonly valid: false } | null {
  const normalized = contentType?.split(';', 1)[0]?.trim().toLowerCase()
  if (!normalized) {
    return null
  }

  if (HTML_CONTENT_TYPES.has(normalized)) {
    return { valid: true, kind: 'html' }
  }
  if (MARKDOWN_CONTENT_TYPES.has(normalized)) {
    return { valid: true, kind: 'markdown' }
  }
  return { valid: false }
}

function extensionFromFileName(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.')
  return dotIndex === -1 ? '' : fileName.slice(dotIndex)
}

function wrapRenderedDocument(body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.55;max-width:820px;margin:40px auto;padding:0 24px;color:#111827;background:#fff}
pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
pre{overflow:auto;padding:16px;background:#f3f4f6;border-radius:8px}
img{max-width:100%}
</style>
</head>
<body>
${body}
</body>
</html>`
}
