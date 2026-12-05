import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { homedir, tmpdir, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TEST_PROJECT } from './test-project.mjs'

const USAGE = `Drive Satura Space from the terminal: the installed app (satura, or --app) or a dev instance (--instance).

  satura [--app | --instance alt | --endpoint <file>] [--project <path>] [--as <name>] [--timeout <s>] [--wait <s>] [--logs <n|all>] [--drift] <command>

  status                      the app's windows, the projects open in them and their agents
  dialogs                     the dialogs open in the app's windows, with their buttons and checkboxes
  answer <button> [--window <id>] [--check <label>]... [--uncheck <label>]...
                              press a dialog button, setting checkboxes first
  quit [--keep-terminals]     quit the app without its confirm dialog; Unity stops gracefully, windows come back next start
  open <folder> [--new] [--unity <version>] [--agent <id>] [--model <m>] [--effort <e>] [--prompt <text> | --prompt-file <file>] [--no-focus]
                              open a project in its own window (--new creates a Unity project there) and start an agent on a task;
                              starts the app first when it isn't running

  handles [filter]            list the app handles, optionally filtered by name or description
  handle <name> ['<json>']    call one handle with params, print status, value and the logs it caused
  result <run> [--wait <s>]   read a long handle's run
  stop <run>                  stop a long handle's run
  exec '<js>' | exec -        run a satura_exec script (from the argument or stdin); --drift shows Drift.
                              unity.*, handles.* and video.* run through packages/mcp/.venv, like an agent's MCP

With --app the project defaults to the Unity project around the current folder; for a dev instance, to ${TEST_PROJECT}. One caller drives the instance at a time: while a call runs, others get busy: <name>, where name is --as or $SATURA_AS. Screenshots from exec are saved as files and their paths printed.`

function parseArgs(argv) {
  const opts = { app: false, instance: 'alt', endpoint: '', project: '', as: process.env.SATURA_AS || '', timeout: 0, wait: undefined, logs: '40', drift: false, open: { new: false, unity: '', agent: '', model: '', effort: '', prompt: '', promptFile: '', focus: true } }
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--app') opts.app = true
    else if (a === '--new') opts.open.new = true
    else if (a === '--unity') opts.open.unity = argv[++i]
    else if (a === '--agent') opts.open.agent = argv[++i]
    else if (a === '--model') opts.open.model = argv[++i]
    else if (a === '--effort') opts.open.effort = argv[++i]
    else if (a === '--prompt') opts.open.prompt = argv[++i]
    else if (a === '--prompt-file') opts.open.promptFile = argv[++i]
    else if (a === '--no-focus') opts.open.focus = false
    else if (a === '--keep-terminals') opts.keepTerminals = true
    else if (a === '--window') opts.window = argv[++i]
    else if (a === '--check') (opts.check ??= []).push(argv[++i])
    else if (a === '--uncheck') (opts.uncheck ??= []).push(argv[++i])
    else if (a === '--instance') opts.instance = argv[++i]
    else if (a === '--endpoint') opts.endpoint = argv[++i]
    else if (a === '--project') opts.project = argv[++i]
    else if (a === '--as') opts.as = argv[++i]
    else if (a === '--timeout') opts.timeout = Number(argv[++i])
    else if (a === '--wait') opts.wait = Number(argv[++i])
    else if (a === '--logs') opts.logs = argv[++i]
    else if (a === '--drift') opts.drift = true
    else if (a === '-h' || a === '--help') rest.unshift('help')
    else rest.push(a)
  }
  return { opts, rest }
}

function appData() {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support')
  if (process.platform === 'win32') return process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
  return process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
}

function endpointFile(opts) {
  if (opts.endpoint) return opts.endpoint
  if (opts.app) return process.env.SATURA_AGENT_HOOKS_ENDPOINT || join(homedir(), '.satura', 'agent-hooks', 'endpoint')
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(opts.instance)) throw new Error(`Bad instance name "${opts.instance}".`)
  return join(appData(), `satura-space-dev-${opts.instance}`, 'agent-hooks', 'endpoint')
}

function endpoint(file, instance) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    throw new Error(instance ? `No endpoint at ${file}. Is dev instance "${instance}" running? Start it with apps/orchestrator/scripts/macos/dev-instance.sh ${instance}.` : `Satura Space isn't running (no ${file}). Start it, or use: satura open <folder>.`)
  }
  const port = Number(/^port=(\d+)/m.exec(text)?.[1])
  const token = /^token=(\S+)/m.exec(text)?.[1]
  if (!port || !token) throw new Error(`The endpoint file ${file} is incomplete.`)
  return { port, token, file }
}

const HERE = dirname(fileURLToPath(import.meta.url))

function bundledResources() {
  const res = join(HERE, '..')
  return existsSync(join(res, 'mcp')) && existsSync(join(res, 'engine')) ? res : null
}

function appExecutable() {
  const res = bundledResources()
  if (!res) return null
  const exe = process.platform === 'win32' ? join(res, '..', 'Satura Space.exe') : process.platform === 'darwin' ? join(res, '..', 'MacOS', 'Satura Space') : join(res, '..', 'satura-space')
  return existsSync(exe) ? exe : null
}

function mcpHelper(opts) {
  const res = opts.app ? bundledResources() : null
  if (res) {
    const exe = join(res, 'mcp', process.platform === 'win32' ? 'satura-space-mcp.exe' : 'satura-space-mcp')
    if (existsSync(exe)) return { cmd: exe, args: ['exec-cli'], dir: join(res, 'mcp'), label: exe }
  }
  const dir = join(HERE, '..', '..', '..', 'packages', 'mcp')
  const python = join(dir, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  return existsSync(python) ? { cmd: python, args: ['-m', 'unity_mcp.exec_cli'], dir, label: python } : null
}

function projectAround(start) {
  let dir = resolve(start)
  for (;;) {
    if (existsSync(join(dir, 'Assets')) && existsSync(join(dir, 'ProjectSettings'))) return dir
    const up = dirname(dir)
    if (up === dir) return resolve(start)
    dir = up
  }
}

function viaMcp(mcp, ep, body, timeoutS) {
  return new Promise((resolve, reject) => {
    const child = spawn(mcp.cmd, [...mcp.args, '--endpoint', ep.file, '--root', body.projectRoot, '--deadline', String(timeoutS + 30)], { cwd: mcp.dir, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (err += c))
    child.on('error', (e) => reject(new Error(`Can't start ${mcp.label}: ${e.message}`)))
    child.on('close', (code) => {
      const line = out.trim().split('\n').pop() ?? ''
      try {
        resolve(JSON.parse(line))
      } catch {
        reject(new Error(`The MCP helper exited with ${code} and no reply.${err ? `\n${err.trim().slice(-2000)}` : ''}`))
      }
    })
    child.stdin.end(JSON.stringify(body))
  })
}

function post(ep, body, timeoutS) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = request(
      { host: '127.0.0.1', port: ep.port, path: '/exec', method: 'POST', headers: { 'content-type': 'application/json', 'x-satura-hook-token': ep.token, 'content-length': Buffer.byteLength(data) } },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (text += c))
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} from the app${res.statusCode === 403 ? ': the token is stale, the instance restarted' : ''}.`))
          try {
            resolve(JSON.parse(text.trim()))
          } catch {
            reject(new Error(`The app sent a reply that is not JSON: ${text.slice(0, 300)}`))
          }
        })
      }
    )
    req.setTimeout((timeoutS + 30) * 1000, () => req.destroy(new Error('The app did not answer in time.')))
    req.on('error', (e) => reject(new Error(`Can't reach the app on port ${ep.port}: ${e.message}`)))
    req.end(data)
  })
}

function readStdin() {
  return new Promise((resolve) => {
    let text = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (c) => (text += c))
    process.stdin.on('end', () => resolve(text))
  })
}

function saveShots(shots) {
  if (!shots?.length) return []
  const dir = join(tmpdir(), 'satura-cli')
  mkdirSync(dir, { recursive: true })
  const stamp = Date.now()
  return shots.map((s, i) => {
    const file = join(dir, `shot-${stamp}-${i + 1}.${s.mime === 'image/jpeg' ? 'jpg' : 'png'}`)
    writeFileSync(file, Buffer.from(s.data, 'base64'))
    return `${file} (${s.width}x${s.height})`
  })
}

function pretty(value) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function tail(lines, limit) {
  if (limit === 'all') return lines
  const n = Math.max(0, Number(limit) || 0)
  if (n === 0) return []
  return lines.length > n ? [`… ${lines.length - n} more`, ...lines.slice(-n)] : lines
}

function printHandleResult(r, limit) {
  const head = [`${r.handle || 'run'}: ${r.status}`, `${r.ms} ms`]
  if (r.run) head.push(`run ${r.run}`)
  if (r.mark) head.push(`mark ${r.mark}`)
  console.log(head.join('  |  '))
  if (r.error) console.log(`error: ${r.error}`)
  for (const d of r.dialogs ?? []) console.log(`dialog: ${d}`)
  if (r.value !== undefined) console.log(pretty(r.value))
  const logs = tail(r.logs ?? [], limit)
  if (logs.length) console.log(`--- logs (${(r.logs ?? []).length}) ---\n${logs.join('\n')}`)
  if (r.status === 'running') console.log(`still running: satura result ${r.run} --wait 60`)
}

async function listHandles(opts, filter) {
  const ep = endpoint(endpointFile(opts), opts.app ? '' : opts.instance)
  const page = 40
  const all = []
  for (let start = 0; ; start += page) {
    const code = filter
      ? `return (await app.handles(${JSON.stringify(filter)})).slice(${start}, ${start + page})`
      : `return (await app.handles('')).slice(${start}, ${start + page}).map((h) => ({ name: h.name, side: h.side, params: h.params, long: h.long }))`
    const reply = await call(opts, ep, 'list', code, opts.timeout || 120)
    if (!reply.ok || start === 0 && reply.result === undefined) return report(opts, 'list', reply)
    const part = JSON.parse(reply.result)
    if (!Array.isArray(part)) return report(opts, 'list', reply)
    all.push(...part)
    if (part.length < page) break
  }
  printList(all, !!filter)
  return 0
}

function printList(list, filtered) {
  if (!Array.isArray(list)) {
    console.log(typeof list === 'string' ? list : pretty(list))
    return
  }
  for (const h of list) {
    console.log(`${h.name}${h.long ? ' (long)' : ''}  [${h.side}]  ${JSON.stringify(h.params)}`)
    if (h.description) console.log(`  ${h.description}`)
  }
  console.log(`${list.length} handle(s)${filtered ? '' : '; handles <filter> shows descriptions'}`)
}

async function main() {
  const { opts, rest } = parseArgs(process.argv.slice(2))
  const [command, ...args] = rest
  if (!command || command === 'help') {
    console.log(USAGE)
    return 0
  }
  if (!opts.project) opts.project = opts.app ? projectAround(process.cwd()) : TEST_PROJECT
  if (command === 'open') return openCommand(opts, args[0])
  const waitArg = opts.wait === undefined ? 'undefined' : String(opts.wait)
  let code
  let kind = 'handle'
  let timeout = opts.timeout || 0
  if (command === 'status') {
    code = `return await app.handle('app.status', {}, { wait: ${waitArg} })`
  } else if (command === 'dialogs') {
    code = `return await app.handle('app.dialogs', {})`
  } else if (command === 'answer') {
    if (!args[0]) throw new Error('answer needs a button label: satura answer Restore')
    code = `return await app.handle('app.answer', ${JSON.stringify({ button: args[0], window: opts.window ?? '', check: opts.check ?? [], uncheck: opts.uncheck ?? [] })})`
  } else if (command === 'quit') {
    code = `return await app.handle('app.quit', { keepTerminals: ${opts.keepTerminals === true} })`
  } else if (command === 'handles') {
    return listHandles(opts, args[0] ?? '')
  } else if (command === 'handle') {
    if (!args[0]) throw new Error('handle needs a name. List them with: handles')
    const params = args[1] ? JSON.parse(args[1]) : {}
    code = `return await app.handle(${JSON.stringify(args[0])}, ${JSON.stringify(params)}, { wait: ${waitArg} })`
    timeout ||= Math.max(120, (opts.wait ?? 30) + 60)
  } else if (command === 'result') {
    code = `return await app.result(${Number(args[0])}, { wait: ${waitArg} })`
    timeout ||= Math.max(120, (opts.wait ?? 0) + 60)
  } else if (command === 'stop') {
    code = `return await app.stop(${Number(args[0])})`
  } else if (command === 'exec') {
    code = args[0] === '-' || args[0] === undefined ? await readStdin() : args[0]
    kind = 'exec'
  } else {
    console.error(`Unknown command ${command}.\n\n${USAGE}`)
    return 2
  }
  timeout ||= 120
  const ep = endpoint(endpointFile(opts), opts.app ? '' : opts.instance)
  return report(opts, kind, await call(opts, ep, kind, code, timeout))
}

function caller(opts) {
  return opts.as || `terminal (${userInfo().username})`
}

async function call(opts, ep, kind, code, timeout) {
  const body = { code, projectRoot: opts.project, timeout, caller: caller(opts), ...(opts.drift ? { drift: true } : {}) }
  const mcp = kind === 'exec' ? mcpHelper(opts) : null
  if (kind === 'exec' && !mcp) console.error('No MCP helper found (the app bundle or packages/mcp/.venv): unity.*, handles.* and video.* calls will fail.')
  return mcp ? viaMcp(mcp, ep, body, timeout) : post(ep, body, timeout)
}

function openParams(opts, folder) {
  if (!folder) throw new Error('open needs a folder: satura open <folder> [--new] [--agent claude] [--prompt <text>]')
  const o = opts.open
  const prompt = o.prompt || (o.promptFile ? readFileSync(resolve(o.promptFile), 'utf8') : '')
  return { folder: resolve(folder), new: o.new, unity: o.unity, agent: o.agent, model: o.model, effort: o.effort, prompt, focus: o.focus }
}

async function openCommand(opts, folder) {
  const params = openParams(opts, folder)
  const timeout = opts.timeout || 1200
  const file = endpointFile(opts)
  let ep = null
  try {
    ep = endpoint(file, opts.app ? '' : opts.instance)
  } catch {
    ep = null
  }
  if (ep) {
    try {
      const code = `return await app.handle('project.open', ${JSON.stringify(params)}, { wait: ${timeout} })`
      return report(opts, 'handle', await post(ep, { code, projectRoot: opts.project, timeout: timeout + 30, caller: caller(opts) }, timeout + 30))
    } catch (e) {
      if (!/Can't reach the app|token is stale/.test(e.message)) throw e
    }
  }
  const exe = opts.app ? appExecutable() : null
  if (!exe) throw new Error(ep ? `The app at ${file} doesn't answer.` : `Satura Space isn't running (no ${file}).`)
  const result = join(tmpdir(), `satura-open-${process.pid}-${Date.now()}.json`)
  const argv = ['--open', params.folder, ...(params.new ? ['--new'] : []), ...(params.unity ? ['--unity', params.unity] : []), ...(params.agent ? ['--agent', params.agent] : []), ...(params.model ? ['--model', params.model] : []), ...(params.effort ? ['--effort', params.effort] : []), '--result', result]
  let promptFile = ''
  if (params.prompt) {
    promptFile = join(tmpdir(), `satura-open-${process.pid}-${Date.now()}.md`)
    writeFileSync(promptFile, params.prompt)
    argv.push('--prompt-file', promptFile)
  }
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  spawn(exe, argv, { detached: true, stdio: 'ignore', env }).unref()
  const until = Date.now() + timeout * 1000
  while (Date.now() < until) {
    if (existsSync(result)) {
      const r = JSON.parse(readFileSync(result, 'utf8'))
      console.log(pretty(r))
      return r.ok ? 0 : 1
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  console.log(`No answer from ${exe} after ${timeout} s; satura status shows what it opened.`)
  return 1
}

function report(opts, kind, reply) {
  const shots = saveShots(reply.shots)
  const logs = (reply.logs ?? []).map((l) => (l.level && l.level !== 'log' ? `[${l.level}] ${l.text}` : l.text))
  let failed = !reply.ok
  if (!reply.ok) {
    console.log(`failed: ${reply.error ?? `${reply.failure?.name}: ${reply.failure?.message}`}`)
    if (reply.failure?.stack) console.log(reply.failure.stack)
  } else {
    const value = reply.result === undefined ? undefined : JSON.parse(reply.result)
    if (kind === 'list') printList(value ?? [], true)
    else if (kind === 'handle' && value && typeof value === 'object' && 'status' in value) {
      printHandleResult(value, opts.logs)
      failed = value.status === 'error' || value.status === 'blocked'
    } else if (value !== undefined) console.log(pretty(value))
    else console.log(`ok in ${reply.ms} ms`)
  }
  if (logs.length) console.log(`--- script console ---\n${tail(logs, opts.logs).join('\n')}`)
  if (reply.steps?.length) console.log(`steps: ${reply.steps.map((s) => `${s.ok ? '' : 'FAILED '}${s.label}${s.ms >= 500 ? ` ${(s.ms / 1000).toFixed(1)}s` : ''}`).join(' · ')}`)
  for (const n of reply.notes ?? []) console.log(`note: ${n}`)
  if (reply.drift) console.log(`drift: ${reply.drift}`)
  for (const s of shots) console.log(`shot: ${s}`)
  return failed ? 1 : 0
}

main().then(
  (code) => process.stdout.write('', () => process.exit(code)),
  (e) => {
    console.error(e.message)
    process.exit(1)
  }
)
