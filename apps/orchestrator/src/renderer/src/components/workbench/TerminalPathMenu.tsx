import { useCallback, useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink, FileText, FolderOpen } from 'lucide-react'
import { FloatingMenu, MenuLabel, menuItemClass } from '../ui/FloatingMenu'
import {
  dismissTerminalPathMenu,
  useTerminalPathMenu,
  type TerminalPathMenuState
} from '../../lib/terminal/terminal-file-links'
import { openFileInApp } from '../../lib/editor/open-file'
import { revealFolder } from '../../lib/editor/open-path'
import { getTerminalInstance } from '../../lib/terminal/terminal-registry'

interface PathAction {
  id: string
  label: string
  icon: ReactNode
  run: () => void
}

const MAX_LABEL = 60

function isHtml(path: string): boolean {
  return /\.html?$/i.test(path)
}

function fileUrl(path: string): string {
  const posix = path.replace(/\\/g, '/')
  const abs = posix.startsWith('/') ? posix : `/${posix}`
  return `file://${encodeURI(abs).replace(/#/g, '%23').replace(/\?/g, '%3F')}`
}

function shownPath(m: TerminalPathMenuState): string {
  const root = m.root?.replace(/\/+$/, '')
  let p = m.path
  if (root && p === root) p = root.split('/').at(-1) || root
  else if (root && p.startsWith(`${root}/`)) p = p.slice(root.length + 1)
  const full = m.line ? `${p}:${m.line}${m.column ? `:${m.column}` : ''}` : p
  return full.length > MAX_LABEL ? `…${full.slice(-(MAX_LABEL - 1))}` : full
}

function actionsFor(m: TerminalPathMenuState): PathAction[] {
  if (m.isDirectory) {
    return [
      {
        id: 'reveal',
        label: 'Reveal in Explorer',
        icon: <FolderOpen size={14} aria-hidden />,
        run: () => {
          if (!revealFolder(m.path, m.root)) void window.api.shell.openPath(m.path).catch(() => {})
        }
      }
    ]
  }
  const open: PathAction = {
    id: 'open',
    label: 'Open',
    icon: <FileText size={14} aria-hidden />,
    run: () =>
      openFileInApp({ file: m.path, line: m.line, column: m.column, ptyId: m.ptyId, preview: true, source: 'terminal' })
  }
  if (!isHtml(m.path)) return [open]
  return [
    open,
    {
      id: 'browser',
      label: 'Open in browser',
      icon: <ExternalLink size={14} aria-hidden />,
      run: () => void window.api.shell.openExternal(fileUrl(m.path)).catch(() => {})
    }
  ]
}

export function TerminalPathMenu({ ptyId }: { ptyId: string }) {
  const menu = useTerminalPathMenu()
  const listRef = useRef<HTMLDivElement>(null)
  const mine = menu && menu.ptyId === ptyId ? menu : null

  const close = useCallback(() => {
    dismissTerminalPathMenu()
    getTerminalInstance(ptyId)?.focus()
  }, [ptyId])

  useEffect(() => {
    if (!mine) return
    listRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [mine])

  if (!mine) return null
  const actions = actionsFor(mine)

  const pick = (action: PathAction): void => {
    dismissTerminalPathMenu()
    action.run()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    const at = buttons.findIndex((b) => b === document.activeElement)
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      pick(actions[Math.max(0, at)] ?? actions[0])
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      buttons[(Math.max(0, at) + step + buttons.length) % buttons.length]?.focus()
    }
  }

  return createPortal(
    <FloatingMenu x={mine.x} y={mine.y} onDismiss={close} className="max-w-96">
      <div ref={listRef} onKeyDown={onKeyDown} data-terminal-path-menu>
        <MenuLabel>
          <span className="block truncate font-mono" title={mine.path}>
            {shownPath(mine)}
          </span>
        </MenuLabel>
        {actions.map((a) => (
          <button key={a.id} className={menuItemClass} onClick={() => pick(a)} data-path-action={a.id}>
            {a.icon}
            {a.label}
          </button>
        ))}
      </div>
    </FloatingMenu>,
    document.body
  )
}
