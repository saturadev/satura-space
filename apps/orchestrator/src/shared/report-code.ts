export const CODE_EXTENSIONS = new Set([
  'cs',
  'shader',
  'hlsl',
  'cginc',
  'compute',
  'shadergraph',
  'uss',
  'uxml',
  'asmdef',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'py',
  'json',
  'yaml',
  'yml',
  'xml',
  'glsl',
  'lua',
  'md',
  'txt'
])

export const LINKED_EXTENSIONS = new Set([
  ...CODE_EXTENSIONS,
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'tga', 'psd', 'exr', 'hdr',
  'mp4', 'mov', 'webm', 'm4v', 'wav', 'mp3', 'ogg', 'flac',
  'prefab', 'unity', 'asset', 'mat', 'anim', 'controller', 'overridecontroller', 'physicmaterial', 'inputactions', 'playable', 'mixer', 'spriteatlas', 'rendertexture', 'lighting', 'terrainlayer',
  'fbx', 'obj', 'glb', 'gltf', 'blend',
  'html', 'htm', 'css', 'scss', 'log', 'csv', 'tsv', 'meta', 'sh', 'toml', 'ini', 'cfg', 'lock', 'pdf', 'zip', 'ttf', 'otf'
])

export const TEXT_EXTENSIONS = new Set([
  ...CODE_EXTENSIONS,
  'html', 'htm', 'css', 'scss', 'log', 'csv', 'tsv', 'meta', 'sh', 'toml', 'ini', 'cfg',
  'prefab', 'unity', 'asset', 'mat', 'anim', 'controller', 'overridecontroller', 'physicmaterial', 'inputactions', 'playable', 'mixer', 'spriteatlas', 'rendertexture', 'lighting', 'terrainlayer'
])

export function isTextPath(p: string): boolean {
  const name = p.slice(p.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 && TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
}

export interface CodeRefResolution {
  ref: string
  status: 'ok' | 'missing' | 'ambiguous'
  rel?: string
  abs?: string
  dir?: boolean
  candidates?: string[]
}

export type CodeFileResult =
  | { ok: true; rel: string; path: string; text: string }
  | { ok: false; error: 'missing' | 'ambiguous' | 'too-large'; rel?: string; candidates?: string[] }

export interface CodeRefMatch {
  start: number
  end: number
  path: string
  line?: number
  endLine?: number
  dir?: boolean
}

const EXT = [...LINKED_EXTENSIONS].sort((a, b) => b.length - a.length).join('|')
const REF_RE = new RegExp(
  `(?<![\\w/.\\\\~-])((?:~/|/|[A-Za-z]:[\\\\/])?(?:[\\w.@-]+[\\\\/])*[\\w@-][\\w.@-]*\\.(?:${EXT}))(?:(?::(\\d+)(?:-(\\d+))?)|(?:\\((\\d+),\\d+\\)))?(?![\\w/\\\\])`,
  'gi'
)
const DIR_RE = /(?<![\w/.\\~-])((?:~\/|\/)?(?:\.?[\w@-][\w.@-]*\/){2,}|(?:~\/|\/)(?:[\w.@-]+\/)+[\w.@-]+\/?|\.sspace\/(?:[\w.@-]+\/)*)(?![\w/\\])/g

export function findCodeRefs(text: string): CodeRefMatch[] {
  const out: CodeRefMatch[] = []
  if (!text) return out
  REF_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = REF_RE.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 8), m.index)
    if (/[a-z]+:\/\/\S*$/i.test(before)) continue
    const line = m[2] ?? m[4]
    out.push({
      start: m.index,
      end: m.index + m[0].length,
      path: m[1].replace(/\\/g, '/'),
      line: line ? Number(line) : undefined,
      endLine: m[3] ? Number(m[3]) : undefined
    })
  }
  DIR_RE.lastIndex = 0
  while ((m = DIR_RE.exec(text))) {
    const start = m.index
    const end = start + m[0].length
    if (out.some((o) => start < o.end && end > o.start)) continue
    const before = text.slice(Math.max(0, start - 8), start)
    if (/[a-z]+:\/\/\S*$/i.test(before) || /[a-z]+:$/i.test(before)) continue
    out.push({ start, end, path: m[1], dir: m[1].endsWith('/') })
  }
  return out.sort((a, b) => a.start - b.start)
}
