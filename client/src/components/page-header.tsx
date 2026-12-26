import type { ReactNode } from 'react'

export function PageHeader({
  title,
  description,
  actions,
  tabs,
  divider = true,
}: {
  title: string
  description?: string
  actions?: ReactNode
  tabs?: ReactNode
  divider?: boolean
}) {
  return (
    <div className={`mb-6 ${divider ? 'border-b pb-5' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {description && (
            <p className="mt-1 text-sm text-muted-foreground">{description}</p>
          )}
        </div>
        {actions && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
        )}
      </div>
      {tabs && <div className="mt-5 max-w-full">{tabs}</div>}
    </div>
  )
}
