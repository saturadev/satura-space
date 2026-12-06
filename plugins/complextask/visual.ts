import zdog from './vendor/zdog.dist.min.js?raw'
import kit from './visual-kit.js?raw'
import type { Visual } from './shared'

const BASE = 'html,body{margin:0;background:#17181b;color:#e6e6e9;font:13px -apple-system,system-ui,sans-serif}'

const CARDS = `html,body{margin:0;background:transparent;color:#e6e7ea;font:13px system-ui,-apple-system,"Segoe UI",sans-serif;overflow:hidden}
.g{display:grid;gap:10px;padding:10px}
.c{display:flex;flex-direction:column;min-width:0;border:1px solid rgba(255,255,255,.1);border-radius:10px;background:#0b0c0f;overflow:hidden}
.a{position:relative;aspect-ratio:4/3}
.a canvas{position:absolute;inset:0;display:block}
.err{position:absolute;left:8px;right:8px;bottom:6px;color:#f87171;font:11px ui-monospace,monospace}
.l{display:flex;align-items:center;justify-content:center;gap:8px;padding:9px 10px 11px;border-top:1px solid rgba(255,255,255,.07);font-weight:600;font-size:14px;letter-spacing:.01em;text-align:center}
.n{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:5px;background:rgba(255,255,255,.08);color:#a9abb1;font:600 11px ui-monospace,monospace;flex:none}
.c.on{border-color:#8196ff;box-shadow:0 0 0 1px #8196ff}
.c.on .l{color:#8196ff}
.c.on .n{background:#8196ff;color:#0f1013}
.c.off{opacity:.38}`

const POST = "const post=()=>parent.postMessage({ctVisual:document.documentElement.scrollHeight},'*');new ResizeObserver(post).observe(document.body);post()"

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)

export function visualDoc(v: Visual, html: (raw: string) => string): string {
  const options = v.options ?? []
  if (!options.length) return `<!doctype html><meta charset="utf-8"><style>${BASE}body{overflow:hidden}</style>${html(v.html)}<script>${POST}</script>`
  const cards = options
    .map((o, i) => `<div class="c" data-label="${esc(o.label)}"><div class="a"><canvas></canvas><div class="err"></div></div><div class="l"><span class="n">${i + 1}</span>${esc(o.label)}</div></div>`)
    .join('')
  const data = JSON.stringify({ options, view: v.view ?? null }).replace(/</g, '\\u003c')
  return `<!doctype html><meta charset="utf-8"><style>${CARDS}</style><div class="g" style="grid-template-columns:repeat(${options.length},minmax(0,1fr))">${cards}</div><script type="application/json" id="ct-data">${data}</script><script>${zdog}</script><script>${kit}</script>`
}
