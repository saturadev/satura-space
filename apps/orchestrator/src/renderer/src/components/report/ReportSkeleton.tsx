import type { ReactElement, ReactNode } from 'react'

export function ReportSkeleton({ state, children }: { state?: string; children?: ReactNode }): ReactElement {
  return (
    <div className="rk-skel" data-report-loading={state ?? 'loading'} aria-busy="true" aria-label="Loading the report">
      <div className="rk-skel-page">
        <div className="rk-skel-head">
          <span className="rk-skel-bar" style={{ width: '46%', height: 20 }} />
          <span className="rk-skel-bar" style={{ width: '28%', height: 12 }} />
        </div>
        <span className="rk-skel-bar" style={{ height: 64 }} />
        <span className="rk-skel-bar" style={{ width: '22%', height: 14 }} />
        <div className="rk-skel-grid">
          <span className="rk-skel-bar" style={{ height: 180 }} />
          <span className="rk-skel-bar" style={{ height: 180 }} />
        </div>
        <span className="rk-skel-bar" style={{ height: 120 }} />
        {children}
      </div>
    </div>
  )
}
