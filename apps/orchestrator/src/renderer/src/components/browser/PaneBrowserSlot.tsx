import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, RotateCw, X } from 'lucide-react'
import type { WebviewTag } from 'electron'
import { debugLog } from '@shared/debug-log'
import { useAppStore } from '../../store'
import { openInSystemBrowser } from '../../lib/browser/open-link'

export const BROWSER_PARTITION = 'persist:satura-browser'

function toUrl(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  if (/^https?:\/\//i.test(s)) return s
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^localhost:/i.test(s)) return null
  if (!/\s/.test(s) && (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(s))) return `http://${s}`
  if (!/\s/.test(s) && /\.[a-z]{2,}(:\d+)?(\/|$)/i.test(s)) return `https://${s}`
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`
}

const btn =
  'flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-white/10 hover:text-zinc-100 disabled:opacity-30 disabled:hover:bg-transparent'

export function PaneBrowserSlot({ tabId, ptyId }: { tabId: string; ptyId: string }) {
  const url = useAppStore((s) => {
    for (const tabs of Object.values(s.tabsByWorkspace)) {
      const t = tabs.find((x) => x.id === tabId)
      if (t) return t.url ?? ''
    }
    return ''
  })
  const setTabUrl = useAppStore((s) => s.setTabUrl)
  const setTabGeneratedLabel = useAppStore((s) => s.setTabGeneratedLabel)
  const [initial] = useState(url)
  const [address, setAddress] = useState(url)
  const [editing, setEditing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [nav, setNav] = useState({ back: false, forward: false })
  const [failure, setFailure] = useState<{ url: string; text: string } | null>(null)
  const ref = useRef<WebviewTag | null>(null)

  useEffect(() => {
    if (!editing) setAddress(url)
  }, [url, editing])

  useEffect(() => {
    const wv = ref.current
    if (!wv) return
    const sync = (): void => {
      try {
        setNav({ back: wv.canGoBack(), forward: wv.canGoForward() })
      } catch {
        setNav({ back: false, forward: false })
      }
    }
    const onNavigate = (e: Electron.DidNavigateEvent): void => {
      setFailure(null)
      setTabUrl(tabId, e.url)
      sync()
    }
    const onInPage = (e: Electron.DidNavigateInPageEvent): void => {
      if (!e.isMainFrame) return
      setTabUrl(tabId, e.url)
      sync()
    }
    const onTitle = (e: Electron.PageTitleUpdatedEvent): void => setTabGeneratedLabel(ptyId, e.title)
    const onStart = (): void => setLoading(true)
    const onStop = (): void => {
      setLoading(false)
      sync()
    }
    const onFail = (e: Electron.DidFailLoadEvent): void => {
      if (!e.isMainFrame || e.errorCode === -3) return
      debugLog(`[browser] ${e.validatedURL.slice(0, 200)} failed to load: ${e.errorDescription} (${e.errorCode})`)
      setFailure({ url: e.validatedURL, text: e.errorDescription || `error ${e.errorCode}` })
    }
    const onReady = (): void => {
      wv.removeEventListener('dom-ready', onReady)
      debugLog(`[browser] tab ${tabId} ready`)
    }
    wv.addEventListener('did-navigate', onNavigate)
    wv.addEventListener('did-navigate-in-page', onInPage)
    wv.addEventListener('page-title-updated', onTitle)
    wv.addEventListener('did-start-loading', onStart)
    wv.addEventListener('did-stop-loading', onStop)
    wv.addEventListener('did-fail-load', onFail)
    wv.addEventListener('dom-ready', onReady)
    return () => {
      wv.removeEventListener('did-navigate', onNavigate)
      wv.removeEventListener('did-navigate-in-page', onInPage)
      wv.removeEventListener('page-title-updated', onTitle)
      wv.removeEventListener('did-start-loading', onStart)
      wv.removeEventListener('did-stop-loading', onStop)
      wv.removeEventListener('did-fail-load', onFail)
      wv.removeEventListener('dom-ready', onReady)
    }
  }, [tabId, ptyId, setTabUrl, setTabGeneratedLabel])

  const go = (next: string): void => {
    setFailure(null)
    void ref.current?.loadURL(next).catch(() => {})
  }

  const submit = (e: FormEvent): void => {
    e.preventDefault()
    const next = toUrl(address)
    setEditing(false)
    ;(document.activeElement as HTMLElement | null)?.blur()
    if (next) go(next)
    else setAddress(url)
  }

  if (!initial) {
    return <div className="flex h-full items-center justify-center text-sm text-zinc-500">This browser tab has no address</div>
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-browser-tab={tabId}>
      <form onSubmit={submit} className="flex h-9 shrink-0 items-center gap-1 border-b border-white/[0.06] px-2">
        <button type="button" className={btn} title="Back" disabled={!nav.back} onClick={() => ref.current?.goBack()}>
          <ArrowLeft size={14} />
        </button>
        <button type="button" className={btn} title="Forward" disabled={!nav.forward} onClick={() => ref.current?.goForward()}>
          <ArrowRight size={14} />
        </button>
        <button
          type="button"
          className={btn}
          title={loading ? 'Stop' : 'Reload'}
          onClick={() => (loading ? ref.current?.stop() : (setFailure(null), ref.current?.reload()))}
        >
          {loading ? <X size={14} /> : <RotateCw size={14} />}
        </button>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onFocus={(e) => {
            setEditing(true)
            e.target.select()
          }}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            setAddress(url)
            e.currentTarget.blur()
          }}
          spellCheck={false}
          className="h-6 min-w-0 flex-1 rounded border border-white/10 bg-sunken px-2 text-xs text-zinc-200 outline-none focus:border-accent/60"
          data-browser-address
        />
        <button type="button" className={btn} title="Open in default browser" onClick={() => openInSystemBrowser(url || initial)}>
          <ExternalLink size={14} />
        </button>
      </form>
      <div className="relative min-h-0 flex-1">
        <webview ref={ref as never} src={initial} partition={BROWSER_PARTITION} allowpopups={'true' as never} className="absolute inset-0 h-full w-full" />
        {failure && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-panel p-6 text-center">
            <p className="text-sm text-zinc-200">Couldn't open {failure.url}</p>
            <p className="text-xs text-zinc-500">{failure.text}</p>
            <div className="flex gap-2">
              <button
                type="button"
                className="rounded bg-white/10 px-2.5 py-1 text-xs text-zinc-100 hover:bg-white/15"
                onClick={() => go(failure.url)}
              >
                Try again
              </button>
              <button
                type="button"
                className="rounded px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/10"
                onClick={() => openInSystemBrowser(failure.url)}
              >
                Open in default browser
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
