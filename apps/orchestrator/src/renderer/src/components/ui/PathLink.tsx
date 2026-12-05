import type { MouseEvent, ReactElement, ReactNode } from 'react'
import { openPath, pathKind } from '../../lib/editor/open-path'

export function PathLink({
  path,
  projectPath,
  bases,
  line,
  column,
  className,
  title,
  children
}: {
  path: string
  projectPath?: string
  bases?: string[]
  line?: number
  column?: number
  className?: string
  title?: string
  children?: ReactNode
}): ReactElement {
  const onClick = (e: MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    void openPath({ file: path, line, column, projectPath, bases: bases ?? (projectPath ? [projectPath] : []) })
  }
  return (
    <button
      type="button"
      onClick={onClick}
      data-path-link={path}
      data-path-kind={pathKind(path)}
      title={title ?? path}
      className={`min-w-0 cursor-pointer truncate text-left underline decoration-white/20 underline-offset-2 hover:text-ink hover:decoration-white/60 ${className ?? ''}`}
    >
      {children ?? path}
    </button>
  )
}
