import { Suspense, lazy, useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { BrowserRouter, Routes, Route, Navigate, NavLink, Link, useLocation } from 'react-router-dom'
import { MutationCache, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import {
  BarChart3,
  Bot,
  Boxes,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  KeyRound,
  LogOut,
  Menu,
  MessageSquareText,
  Moon,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  Sparkles,
  Sun,
  X,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { AuthGate, ChangeCredentialsModal, type AuthStatus } from '@/components/auth-gate'
import { CommandPalette } from '@/components/command-palette'
import { openCommandPalette } from '@/components/command-palette-state'
import { ErrorBoundary } from '@/components/error-boundary'
import { SettingsDialog } from '@/components/settings-dialog'
import { UpdatesDialog } from '@/components/updates-dialog'
import { OPEN_UPDATES_EVENT } from '@/lib/updates'
import { Toaster } from '@/components/toaster'
import { UpdateReminder } from '@/components/update-reminder'
import { NewBuildPrompt } from '@/components/new-build-prompt'
import { usePremium } from '@/hooks/use-premium'
import { I18nProvider, useI18n } from '@/i18n'
import { apiFetch, logout } from '@/lib/api'
import { toast } from '@/lib/toast'
import { ThemeProvider } from '@/theme'
import { useTheme } from '@/theme-context'

// Route pages are code-split: each loads on first navigation instead of
// shipping in the entry chunk. Shell, sidebar and auth gate stay eager.
const KeysPage = lazy(() => import('@/pages/KeysPage'))
const PlaygroundPage = lazy(() => import('@/pages/PlaygroundPage'))
const FallbackPage = lazy(() => import('@/pages/FallbackPage'))
const ModelDetailPage = lazy(() => import('@/pages/ModelDetailPage'))
const FusionPage = lazy(() => import('@/pages/FusionPage'))
const EmbeddingsPage = lazy(() => import('@/pages/EmbeddingsPage'))
const ImagePage = lazy(() => import('@/pages/ImagePage'))
const VideoPage = lazy(() => import('@/pages/VideoPage'))
const AudioPage = lazy(() => import('@/pages/AudioPage'))
const SearchPage = lazy(() => import('@/pages/SearchPage'))
const DecisionPage = lazy(() => import('@/pages/DecisionPage'))
const MediaDetailPage = lazy(() => import('@/pages/MediaDetailPage'))
const EmbeddingDetailPage = lazy(() => import('@/pages/EmbeddingDetailPage'))
const AnalyticsPage = lazy(() => import('@/pages/AnalyticsPage'))
const LogsPage = lazy(() => import('@/pages/LogsPage'))
const PremiumPage = lazy(() => import('@/pages/PremiumPage'))
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage'))
const AgentsPage = lazy(() => import('@/pages/AgentsPage'))

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000 } },
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      if (mutation.meta?.silenceToast) return
      toast.error(error instanceof Error ? error.message : String(error))
    },
  }),
})

const modelItems = [
  { to: '/models/chat', labelKey: 'models.chatModelsTab' },
  { to: '/models/image', labelKey: 'models.imageTab' },
  { to: '/models/video', labelKey: 'models.videoTab' },
  { to: '/models/audio', labelKey: 'models.audioTab' },
  { to: '/models/embeddings', labelKey: 'models.embeddingsTab' },
  { to: '/models/decision', labelKey: 'decision.tab' },
  { to: '/models/search', labelKey: 'search.tab' },
  { to: '/models/fusion', labelKey: 'models.fusionTab' },
]

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)

// True when the dashboard runs inside the desktop shell (Electron preload sets this).
const isDesktopApp = typeof window !== 'undefined'
  && (window as Window & { __FREEAPI_DESKTOP__?: boolean }).__FREEAPI_DESKTOP__ === true

const desktopPlatform = typeof window !== 'undefined'
  ? (window as Window & { __FREEAPI_PLATFORM__?: string }).__FREEAPI_PLATFORM__
  : undefined

const isMacDesktop = isDesktopApp && (
  desktopPlatform ? desktopPlatform === 'darwin' : (typeof navigator !== 'undefined' && /Macintosh|Mac OS X/.test(navigator.userAgent))
)

if (isDesktopApp) {
  document.documentElement.classList.add('desktop')
  if (isMacDesktop) {
    document.documentElement.classList.add('desktop-mac')
  }
}

function Brand({ onClick }: { onClick?: () => void }) {
  return (
    <Link
      to="/"
      onClick={onClick}
      className="flex min-w-0 items-center gap-2.5 text-sidebar-foreground transition-opacity hover:opacity-80"
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground text-background">
        <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3L4 7.5v9L12 21l8-4.5v-9L12 3z" />
          <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
        </svg>
      </span>
      <span className="truncate text-sm font-semibold tracking-tight">OpenLLM</span>
    </Link>
  )
}

function SidebarNavLink({
  to,
  icon: Icon,
  label,
  onNavigate,
}: {
  to: string
  icon: ComponentType<{ className?: string }>
  label: string
  onNavigate?: () => void
}) {
  return (
    <NavLink
      to={to}
      onClick={onNavigate}
      className={({ isActive }) =>
        `group flex items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm transition-colors ${
          isActive
            ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
            : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'
        }`
      }
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{label}</span>
    </NavLink>
  )
}

function SidebarSectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-2.5 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80">
      {children}
    </div>
  )
}

function useBreadcrumb() {
  const { t } = useI18n()
  const { pathname } = useLocation()

  if (pathname.startsWith('/models')) {
    const sub = modelItems.find(item => pathname === item.to || pathname.startsWith(`${item.to}/`))
    if (sub) {
      return [t('nav.models'), t(sub.labelKey)]
    }
    if (pathname.startsWith('/models/transcription')) {
      return [t('nav.models'), t('models.audioTab')]
    }
    return [t('nav.models')]
  }
  if (pathname.startsWith('/playground')) return [t('nav.playground')]
  if (pathname.startsWith('/keys')) return [t('nav.keys')]
  if (pathname.startsWith('/agents')) return [t('nav.agents')]
  if (pathname.startsWith('/analytics')) return [t('nav.analytics')]
  if (pathname.startsWith('/logs')) return [t('nav.logs')]
  if (pathname.startsWith('/premium')) return [t('nav.premium')]
  return ['OpenLLM']
}

function SidebarContent({
  onCloseMobile,
  onOpenSettings,
  onOpenUpdates,
  onChangeEmail,
  onChangePassword,
  showLocalCredentials,
  showUpgrade,
  accountEmail,
}: {
  onCloseMobile?: () => void
  onOpenSettings: () => void
  onOpenUpdates: () => void
  onChangeEmail: () => void
  onChangePassword: () => void
  showLocalCredentials: boolean
  showUpgrade: boolean
  accountEmail: string
}) {
  const { t } = useI18n()
  const { pathname } = useLocation()
  const inModels = pathname.startsWith('/models')
  const [modelsOpen, setModelsOpen] = useState(true)

  const initials = (accountEmail || 'A').trim().charAt(0).toUpperCase() || 'A'

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Brand header */}
      <div
        className={`flex h-14 shrink-0 items-center justify-between border-b border-sidebar-border px-4 ${isMacDesktop && !onCloseMobile ? 'pl-20' : ''}`}
        style={isDesktopApp && !onCloseMobile ? ({ WebkitAppRegion: 'drag' } as React.CSSProperties) : undefined}
      >
        <div style={isDesktopApp && !onCloseMobile ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) : undefined}>
          <Brand onClick={onCloseMobile} />
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      {/* Scrollable navigation groups */}
      <nav aria-label="Primary navigation" className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 py-4">
        <div>
          <SidebarSectionLabel>Workspace</SidebarSectionLabel>
          <div className="space-y-0.5">
            <div>
              <button
                type="button"
                onClick={() => setModelsOpen(open => !open)}
                aria-expanded={modelsOpen}
                className={`flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm transition-colors ${
                  inModels
                    ? 'font-medium text-sidebar-foreground'
                    : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'
                }`}
              >
                <Boxes className="size-4 shrink-0" />
                <span className="flex-1 truncate text-start">{t('nav.models')}</span>
                <ChevronDown
                  className={`size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 ${modelsOpen ? '' : '-rotate-90'}`}
                />
              </button>
              {modelsOpen && (
                <div className="ms-4 mt-0.5 space-y-0.5 border-s border-sidebar-border ps-2.5">
                  {modelItems.map(item => (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      onClick={onCloseMobile}
                      className={({ isActive }) =>
                        `block whitespace-nowrap rounded-md px-2 py-1.5 text-[13px] transition-colors ${
                          isActive
                            ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
                            : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'
                        }`
                      }
                    >
                      {t(item.labelKey)}
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
            <SidebarNavLink
              to="/playground"
              icon={MessageSquareText}
              label={t('nav.playground')}
              onNavigate={onCloseMobile}
            />
          </div>
        </div>

        <div>
          <SidebarSectionLabel>Configuration</SidebarSectionLabel>
          <div className="space-y-0.5">
            <SidebarNavLink
              to="/keys"
              icon={KeyRound}
              label={t('nav.keys')}
              onNavigate={onCloseMobile}
            />
            <SidebarNavLink
              to="/agents"
              icon={Bot}
              label={t('nav.agents')}
              onNavigate={onCloseMobile}
            />
          </div>
        </div>

        <div>
          <SidebarSectionLabel>Observability</SidebarSectionLabel>
          <div className="space-y-0.5">
            <SidebarNavLink
              to="/analytics"
              icon={BarChart3}
              label={t('nav.analytics')}
              onNavigate={onCloseMobile}
            />
            <SidebarNavLink
              to="/logs"
              icon={ScrollText}
              label={t('nav.logs')}
              onNavigate={onCloseMobile}
            />
          </div>
        </div>
      </nav>

      {/* Utility & Account Footer */}
      <div className="shrink-0 space-y-0.5 border-t border-sidebar-border p-3">
        <SidebarNavLink
          to="/premium"
          icon={Sparkles}
          label={showUpgrade ? t('nav.upgrade') : t('nav.premium')}
          onNavigate={onCloseMobile}
        />
        <button
          type="button"
          onClick={() => {
            onCloseMobile?.()
            onOpenSettings()
          }}
          className="flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
        >
          <Settings className="size-4 shrink-0" />
          <span className="truncate">{t('nav.settings')}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onCloseMobile?.()
            onOpenUpdates()
          }}
          className="flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
        >
          <RefreshCw className="size-4 shrink-0" />
          <span className="truncate">{t('settings.checkForUpdates')}</span>
        </button>

        {!isDesktopApp && (
          <div className="pt-2 mt-2 border-t border-sidebar-border/80">
            <DropdownMenu>
              <DropdownMenuTrigger
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-start transition-colors hover:bg-sidebar-accent/70"
                aria-label={t('nav.openMenu')}
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-sidebar-border bg-background text-xs font-medium text-foreground">
                  {initials}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-sidebar-foreground">
                  {accountEmail}
                </span>
                <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-52">
                {showLocalCredentials && (
                  <>
                    <DropdownMenuItem
                      onClick={() => {
                        onCloseMobile?.()
                        onChangeEmail()
                      }}
                    >
                      <span className="flex size-4 items-center justify-center font-serif text-xs font-bold">@</span>
                      {t('auth.changeEmail')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => {
                        onCloseMobile?.()
                        onChangePassword()
                      }}
                    >
                      <KeyRound />
                      {t('auth.changePassword')}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem onClick={() => logout()}>
                  <LogOut />
                  {t('nav.signOut')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </div>
  )
}

function SidebarAndTopbar({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const { pathname } = useLocation()
  const { resolvedDark, setTheme } = useTheme()
  const breadcrumbs = useBreadcrumb()
  const [mobileOpenPath, setMobileOpenPath] = useState<string | null>(null)
  const mobileOpen = mobileOpenPath === pathname
  const closeMobile = () => setMobileOpenPath(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [updatesOpen, setUpdatesOpen] = useState(false)
  const [credentialsMode, setCredentialsMode] = useState<'password' | 'email' | null>(null)

  useEffect(() => {
    const open = () => setUpdatesOpen(true)
    window.addEventListener(OPEN_UPDATES_EVENT, open)
    return () => window.removeEventListener(OPEN_UPDATES_EVENT, open)
  }, [])

  useEffect(() => {
    if (!mobileOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpenPath(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen])

  const { data: authStatus } = useQuery<AuthStatus>({
    queryKey: ['auth-status'],
    queryFn: () => apiFetch('/api/auth/status'),
    staleTime: 30_000,
  })
  const showLocalCredentials = authStatus?.hasLocalPassword !== false
  const accountEmail = authStatus?.email || 'Local Workspace'
  const { data: premium, licensed, isLoading: premiumLoading, isError: premiumError } = usePremium()
  const showUpgrade = Boolean(premium) && !licensed && !premiumLoading && !premiumError

  const sharedSidebarProps = {
    onOpenSettings: () => setSettingsOpen(true),
    onOpenUpdates: () => setUpdatesOpen(true),
    onChangeEmail: () => setCredentialsMode('email'),
    onChangePassword: () => setCredentialsMode('password'),
    showLocalCredentials,
    showUpgrade,
    accountEmail,
  }

  return (
    <>
      {/* Desktop persistent left sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 border-r border-sidebar-border bg-sidebar text-sidebar-foreground lg:flex lg:flex-col">
        <SidebarContent {...sharedSidebarProps} />
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px] lg:hidden"
          onClick={closeMobile}
          aria-hidden="true"
        />
      )}
      <aside
        className={`fixed inset-y-0 start-0 z-50 flex w-64 max-w-[85vw] flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-xl transition-transform duration-200 ease-out lg:hidden ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
        aria-hidden={!mobileOpen}
      >
        <SidebarContent {...sharedSidebarProps} onCloseMobile={closeMobile} />
      </aside>

      {/* Main workspace column */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header
          className={`sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-4 border-b px-4 backdrop-blur sm:px-6 ${
            isMacDesktop ? 'bg-background/45' : 'bg-background/85'
          }`}
          style={isDesktopApp ? ({ WebkitAppRegion: 'drag' } as React.CSSProperties) : undefined}
        >
          <div
            className="flex min-w-0 items-center gap-2.5"
            style={isDesktopApp ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) : undefined}
          >
            <button
              type="button"
              onClick={() => setMobileOpenPath(pathname)}
              aria-label={t('nav.openMenu')}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:hidden"
            >
              <Menu className="size-4" />
            </button>
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm">
              {breadcrumbs.map((crumb, index) => {
                const isLast = index === breadcrumbs.length - 1
                return (
                  <span key={`${crumb}-${index}`} className="flex min-w-0 items-center gap-1.5">
                    {index > 0 && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />}
                    <span
                      className={
                        isLast
                          ? 'truncate font-medium text-foreground'
                          : 'hidden truncate text-muted-foreground sm:inline'
                      }
                    >
                      {crumb}
                    </span>
                  </span>
                )
              })}
            </nav>
          </div>

          <div
            className="flex shrink-0 items-center gap-2"
            style={isDesktopApp ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) : undefined}
          >
            <button
              type="button"
              onClick={openCommandPalette}
              aria-label={t('palette.title')}
              className="inline-flex h-8 items-center gap-2 rounded-lg border bg-muted/40 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Search className="size-3.5 shrink-0" />
              <span className="hidden sm:inline">{t('palette.title')}</span>
              <kbd className="hidden rounded border bg-background px-1 py-0.5 text-[10px] font-medium text-muted-foreground sm:inline">
                {isMac ? '⌘K' : 'Ctrl K'}
              </kbd>
            </button>
            <button
              type="button"
              onClick={() => setTheme(resolvedDark ? 'light' : 'dark')}
              aria-label={resolvedDark ? t('nav.switchLight') : t('nav.switchDark')}
              title={resolvedDark ? t('nav.switchLight') : t('nav.switchDark')}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted/40 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {resolvedDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </button>
          </div>
        </header>

        {children}
      </div>

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <UpdatesDialog open={updatesOpen} onOpenChange={setUpdatesOpen} />
      {credentialsMode && (
        <ChangeCredentialsModal mode={credentialsMode} onClose={() => setCredentialsMode(null)} />
      )}
    </>
  )
}

// Neutral placeholder while a lazily loaded route chunk arrives.
function RouteFallback() {
  const { t } = useI18n()
  return <div className="min-h-[40vh]" role="status" aria-busy="true" aria-label={t('common.loading')} />
}

// Keyed by pathname so navigating away from a crashed page resets the boundary.
function PageBoundary({ children }: { children: ReactNode }) {
  const location = useLocation()
  return <ErrorBoundary key={location.pathname}>{children}</ErrorBoundary>
}

// Routes that own the whole viewport instead of sitting in the shell's centred,
// padded column. Only the Playground so far: its three columns run edge to edge
// and the transcript scrolls inside its own pane.
const FULL_BLEED_ROUTES = new Set(['/playground'])

function PageContainer({ children }: { children: ReactNode }) {
  const location = useLocation()
  const fullBleed = FULL_BLEED_ROUTES.has(location.pathname)
  return (
    <main className={fullBleed ? 'flex min-h-0 flex-1 flex-col' : 'mx-auto w-full max-w-6xl px-5 py-7 sm:px-8'}>
      {children}
    </main>
  )
}

function AppShell({ children }: { children: ReactNode }) {
  const location = useLocation()
  const fullBleed = FULL_BLEED_ROUTES.has(location.pathname)
  return (
    <div className={`flex ${fullBleed ? 'h-dvh overflow-hidden' : 'min-h-screen'} ${isMacDesktop ? 'desktop-backdrop' : 'bg-background'}`}>
      {children}
    </div>
  )
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <I18nProvider>
          <BrowserRouter basename={import.meta.env.BASE_URL}>
            <AuthGate>
              <AppShell>
                <SidebarAndTopbar>
                  <PageContainer>
                    <PageBoundary>
                      <Suspense fallback={<RouteFallback />}>
                        <Routes>
                          <Route path="/" element={<Navigate to="/models/chat" replace />} />
                          <Route path="/models" element={<Navigate to="/models/chat" replace />} />
                          <Route path="/models/chat" element={<FallbackPage />} />
                          <Route path="/models/chat/:id" element={<ModelDetailPage />} />
                          <Route path="/models/fusion" element={<FusionPage />} />
                          <Route path="/models/embeddings" element={<EmbeddingsPage />} />
                          <Route path="/models/embeddings/:id" element={<EmbeddingDetailPage />} />
                          <Route path="/models/image" element={<ImagePage />} />
                          <Route path="/models/image/:id" element={<MediaDetailPage modality="image" />} />
                          <Route path="/models/video" element={<VideoPage />} />
                          <Route path="/models/video/:id" element={<MediaDetailPage modality="video" />} />
                          <Route path="/models/audio" element={<AudioPage />} />
                          <Route path="/models/audio/:id" element={<MediaDetailPage modality="audio" />} />
                          <Route path="/models/transcription/:id" element={<MediaDetailPage modality="transcription" />} />
                          <Route path="/models/search" element={<SearchPage />} />
                          <Route path="/models/decision" element={<DecisionPage />} />
                          <Route path="/playground" element={<PlaygroundPage />} />
                          <Route path="/keys" element={<KeysPage />} />
                          <Route path="/agents" element={<AgentsPage />} />
                          <Route path="/fallback" element={<Navigate to="/models/chat" replace />} />
                          <Route path="/analytics" element={<AnalyticsPage />} />
                          <Route path="/logs" element={<LogsPage />} />
                          <Route path="/premium" element={<PremiumPage />} />
                          <Route path="/test" element={<Navigate to="/playground" replace />} />
                          <Route path="/health" element={<Navigate to="/keys" replace />} />
                          <Route path="*" element={<NotFoundPage />} />
                        </Routes>
                      </Suspense>
                    </PageBoundary>
                  </PageContainer>
                </SidebarAndTopbar>
                <Toaster />
                <CommandPalette />
                <UpdateReminder />
                <NewBuildPrompt />
              </AppShell>
            </AuthGate>
          </BrowserRouter>
        </I18nProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
}

export default App
