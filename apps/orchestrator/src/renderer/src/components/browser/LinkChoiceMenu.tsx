import { useState } from 'react'
import { Compass, ExternalLink } from 'lucide-react'
import { FloatingMenu, MenuLabel, MenuSeparator, menuItemClass } from '../ui/FloatingMenu'
import { Checkbox } from '../ui/Checkbox'
import { useAppStore } from '../../store'
import { dismissLinkChoice, openInBrowserTab, openInSystemBrowser, useLinkChoice } from '../../lib/browser/open-link'

function shortUrl(url: string): string {
  const s = url.replace(/^https?:\/\//i, '')
  return s.length > 60 ? `${s.slice(0, 57)}…` : s
}

export function LinkChoiceMenu() {
  const choice = useLinkChoice()
  const [remember, setRemember] = useState(false)
  const updateSettings = useAppStore((s) => s.updateSettings)
  if (!choice) return null
  const close = (): void => {
    setRemember(false)
    dismissLinkChoice()
  }
  const pick = (where: 'app' | 'browser'): void => {
    if (remember) updateSettings({ terminalLinks: where })
    if (where === 'browser' || !openInBrowserTab(choice.url, choice.ptyId)) openInSystemBrowser(choice.url)
    close()
  }
  return (
    <FloatingMenu x={choice.x} y={choice.y} onDismiss={close} className="max-w-80">
      <MenuLabel>{shortUrl(choice.url)}</MenuLabel>
      <button className={menuItemClass} onClick={() => pick('app')} data-link-choice="app">
        <Compass size={14} aria-hidden />
        Open in Satura Space
      </button>
      <button className={menuItemClass} onClick={() => pick('browser')} data-link-choice="browser">
        <ExternalLink size={14} aria-hidden />
        Open in default browser
      </button>
      <MenuSeparator />
      <label className="flex cursor-default items-center gap-2 px-2 py-1.5 text-xs text-ink-3">
        <Checkbox checked={remember} onChange={setRemember} />
        Remember, change in Settings
      </label>
    </FloatingMenu>
  )
}
