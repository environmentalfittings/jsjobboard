import { Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { NavBar } from './components/NavBar'
import { ReadOnlyBanner } from './components/ReadOnlyBanner'
import { ToastProvider } from './components/ToastNotification'
import { AuthProvider, useAuth } from './contexts/AuthContext'
import { OrganizationProvider } from './contexts/OrganizationContext'
import { DashboardPage } from './pages/DashboardPage'
import { JobBoardPage } from './pages/JobBoardPage'
import { LoginPage, type UserRole } from './pages/LoginPage'
import { useEffect } from 'react'
import { ReportsPage } from './pages/ReportsPage'
import { DemandProfileReportPage } from './pages/DemandProfileReportPage'
import { CustomerBreakdownReportPage } from './pages/CustomerBreakdownReportPage'
import { SeasonalityReportPage } from './pages/SeasonalityReportPage'
import { CustomerAliasesAdminPage } from './pages/CustomerAliasesAdminPage'
import { StatusPrioritiesPage } from './pages/StatusPrioritiesPage'
import { ShopTvBoardPage } from './pages/ShopTvBoardPage'
import { CompanyCalendarPage } from './pages/CompanyCalendarPage'
import { TestLogEntryPage } from './pages/TestLogEntryPage'
import { ValveCardTicketPage } from './pages/ValveCardTicketPage'
import { NewJobPage } from './pages/NewJobPage'
import { AdminListsPage } from './pages/AdminListsPage'
import { AdminInventoryPage } from './pages/AdminInventoryPage'
import { AdminEmployeesPage } from './pages/AdminEmployeesPage'
import { AdminEmployeesPrintPage } from './pages/AdminEmployeesPrintPage'
import { ResourcesPage } from './pages/ResourcesPage'
import { SalesHomePage } from './components/sales/SalesHomePage'
import { SalesRfqPage } from './components/sales/RfqEditor'
import { SalesCustomerPage } from './components/sales/SalesCustomerPage'
import { SalesSetupPage } from './components/sales/SalesSetupPage'
import { MyWorkPage } from './pages/MyWorkPage'
import { ReceivedValvesPage } from './pages/ReceivedValvesPage'
import { TravelerPage } from './pages/TravelerPage'
import { ItpPage } from './pages/ItpPage'
import { ItpTravelerViewPage } from './pages/ItpTravelerViewPage'
import { ItpTemplatePreviewPage } from './pages/ItpTemplatePreviewPage'
import { NeededPartsPage } from './pages/NeededPartsPage'
import { CustomerLogin } from './pages/CustomerLogin'
import { CustomerPortal } from './pages/CustomerPortal'
import { CustomerTravelerView } from './pages/CustomerTravelerView'
import { TravelerInspectionPage } from './pages/TravelerInspectionPage'
import { FeedbackInboxPage } from './pages/FeedbackInboxPage'
import { MessagesPage } from './pages/MessagesPage'
import { ManagerDashboardPage } from './pages/ManagerDashboardPage'
import { MteCalibrationsPage } from './pages/MteCalibrationsPage'
import { QualityIncrFormPage } from './pages/QualityIncrFormPage'
import { QualityTeamPage } from './pages/QualityTeamPage'
import { useCompanyWorkflow } from './hooks/useCompanyWorkflow'
import {
  can,
  canAccessEmployeesPage,
  canAccessTestLog,
  defaultHomePath,
  effectiveAppRole,
  isShopRole,
} from './lib/roles'
import { loginPathWithReturn, readLoginReturnPath } from './lib/loginReturn'
import { useOrganization } from './contexts/OrganizationContext'
import { loadStatusWorkflowConfig } from './lib/statusWorkflow'

function ShopRoute({ children }: { children: React.ReactNode }) {
  const { role } = useAuth()
  const location = useLocation()
  if (!role) {
    return <Navigate to={loginPathWithReturn(`${location.pathname}${location.search}`)} replace />
  }
  if (!isShopRole(role)) return <Navigate to="/login" replace />
  return <>{children}</>
}

function LoginRoute({
  onLogin,
}: {
  onLogin: (options?: { localRole?: UserRole; username?: string }) => void | Promise<void>
}) {
  const { role } = useAuth()
  const [params] = useSearchParams()
  const next = readLoginReturnPath(`?${params.toString()}`)
  if (role) return <Navigate to={next || defaultHomePath(role)} replace />
  return <LoginPage onLogin={onLogin} />
}

function AppRoutes() {
  const navigate = useNavigate()
  const { user, username, role, loading, handleLogin, handleLogout } = useAuth()
  const { isOrgSuperAdmin } = useOrganization()
  const workflow = useCompanyWorkflow()
  const appRole = effectiveAppRole(role, isOrgSuperAdmin) ?? role

  useEffect(() => {
    if (!can(appRole, 'createJob')) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.key === 'n' || e.key === 'N')) return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const active = document.activeElement
      if (active) {
        const tag = active.tagName.toLowerCase()
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return
      }
      navigate('/new-job')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [appRole, navigate])

  useEffect(() => {
    if (!appRole || !isShopRole(appRole)) return
    // Load the active company's rework workflow (JS Valve from Supabase; VSI from local defaults).
    void loadStatusWorkflowConfig(workflow.key)
  }, [appRole, workflow.key])

  return (
    <div className="app-shell">
      {loading ? null : appRole && isShopRole(appRole) ? (
        <>
          <NavBar
            role={appRole}
            username={username}
            userId={user?.id ?? null}
            onLogout={() => void handleLogout()}
          />
          {appRole === 'viewer' ? <ReadOnlyBanner /> : null}
        </>
      ) : null}
      <main className="page-content">
        {loading ? (
          <div className="loading">Checking login…</div>
        ) : (
          <Routes>
            <Route path="/login" element={<LoginRoute onLogin={handleLogin} />} />
            <Route
              path="/"
              element={<Navigate to={role ? defaultHomePath(appRole) : user ? '/customer-portal' : '/login'} replace />}
            />
            <Route path="/customer-login" element={<CustomerLogin />} />
            <Route path="/customer-portal" element={user ? <CustomerPortal /> : <Navigate to="/customer-login" replace />} />
            <Route
              path="/customer-portal/traveler/:valveId"
              element={user ? <CustomerTravelerView /> : <Navigate to="/customer-login" replace />}
            />
            <Route
              path="/my-work"
              element={
                <ShopRoute>
                  <MyWorkPage user={user} onLogout={() => void handleLogout()} />
                </ShopRoute>
              }
            />
            <Route
              path="/supervisor-dashboard"
              element={<Navigate to={role ? defaultHomePath(appRole) : '/login'} replace />}
            />
            <Route
              path="/dashboard"
              element={
                <ShopRoute>
                  <DashboardPage />
                </ShopRoute>
              }
            />
            <Route
              path="/status-priorities"
              element={
                <ShopRoute>
                  <StatusPrioritiesPage />
                </ShopRoute>
              }
            />
            <Route
              path="/calendar"
              element={
                <ShopRoute>
                  <CompanyCalendarPage />
                </ShopRoute>
              }
            />
            <Route
              path="/shop-tv"
              element={
                <ShopRoute>
                  <ShopTvBoardPage />
                </ShopRoute>
              }
            />
            <Route
              path="/received-valves"
              element={
                <ShopRoute>
                  <ReceivedValvesPage />
                </ShopRoute>
              }
            />
            <Route
              path="/new-job"
              element={
                can(appRole, 'createJob') && role ? (
                  <NewJobPage role={appRole!} />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/job-board"
              element={
                <ShopRoute>
                  <JobBoardPage role={appRole ?? undefined} username={username} />
                </ShopRoute>
              }
            />
            <Route
              path="/jobs/:id"
              element={
                <ShopRoute>
                  <JobBoardPage role={appRole ?? undefined} username={username} />
                </ShopRoute>
              }
            />
            <Route
              path="/itp-template-preview"
              element={
                <ShopRoute>
                  <ItpTemplatePreviewPage />
                </ShopRoute>
              }
            />
            <Route
              path="/itp/:id"
              element={
                <ShopRoute>
                  <ItpPage />
                </ShopRoute>
              }
            />
            <Route
              path="/itp/:id/traveler"
              element={
                <ShopRoute>
                  <ItpTravelerViewPage />
                </ShopRoute>
              }
            />
            <Route
              path="/needed-parts"
              element={
                <ShopRoute>
                  <NeededPartsPage />
                </ShopRoute>
              }
            />
            <Route
              path="/test-log-entry"
              element={
                canAccessTestLog(appRole) ? (
                  <TestLogEntryPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/valve-card-ticket"
              element={
                <ShopRoute>
                  <ValveCardTicketPage />
                </ShopRoute>
              }
            />
            <Route
              path="/traveler/:valveId/inspection"
              element={
                <ShopRoute>
                  <TravelerInspectionPage />
                </ShopRoute>
              }
            />
            <Route
              path="/traveler/:valveId"
              element={
                <ShopRoute>
                  <TravelerPage />
                </ShopRoute>
              }
            />
            <Route
              path="/admin/manager-dashboard"
              element={
                can(appRole, 'viewReports') ? (
                  <ManagerDashboardPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/reports"
              element={
                can(appRole, 'viewReports') ? (
                  <ReportsPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/reports/demand-profile"
              element={
                can(appRole, 'viewReports') ? (
                  <DemandProfileReportPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/reports/customer-breakdown"
              element={
                can(appRole, 'viewReports') ? (
                  <CustomerBreakdownReportPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/reports/seasonality"
              element={
                can(appRole, 'viewReports') ? (
                  <SeasonalityReportPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/admin/customer-aliases"
              element={
                can(appRole, 'manageLists') ? (
                  <CustomerAliasesAdminPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/resources"
              element={
                <ShopRoute>
                  <ResourcesPage />
                </ShopRoute>
              }
            />
            <Route path="/resources/sales" element={<ShopRoute><SalesHomePage /></ShopRoute>} />
            <Route path="/resources/sales/setup" element={<ShopRoute><SalesSetupPage /></ShopRoute>} />
            <Route path="/resources/sales/customer/new" element={<ShopRoute><SalesCustomerPage /></ShopRoute>} />
            <Route path="/resources/sales/customer/:id" element={<ShopRoute><SalesCustomerPage /></ShopRoute>} />
            <Route path="/resources/sales/rfq/new" element={<ShopRoute><SalesRfqPage /></ShopRoute>} />
            <Route path="/resources/sales/rfq/new/:section" element={<ShopRoute><SalesRfqPage /></ShopRoute>} />
            <Route path="/resources/sales/rfq/:id" element={<ShopRoute><SalesRfqPage /></ShopRoute>} />
            <Route path="/resources/sales/rfq/:id/:section" element={<ShopRoute><SalesRfqPage /></ShopRoute>} />
            <Route
              path="/technicians"
              element={
                canAccessEmployeesPage(appRole) ? (
                  <Navigate to="/admin/employees?tab=shop" replace />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/admin/mte-calibrations"
              element={<Navigate to="/quality-team/mte-calibrations" replace />}
            />
            <Route
              path="/quality-team/mte-calibrations"
              element={
                can(appRole, 'accessMteCalibrations') ? (
                  <MteCalibrationsPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/admin/inventory"
              element={
                can(appRole, 'openAdminTools') ? (
                  <AdminInventoryPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/admin/lists"
              element={
                can(appRole, 'manageLists') ? (
                  <AdminListsPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/admin/employees"
              element={
                canAccessEmployeesPage(appRole) ? (
                  <AdminEmployeesPage isAdmin={can(appRole, 'manageEmployeeAccounts')} />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/admin/employees/print-usernames"
              element={
                can(appRole, 'manageEmployeeAccounts') ? (
                  <AdminEmployeesPrintPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/quality-team"
              element={
                <ShopRoute>
                  <QualityTeamPage />
                </ShopRoute>
              }
            />
            <Route
              path="/quality-team/incrs/new"
              element={
                <ShopRoute>
                  <QualityIncrFormPage />
                </ShopRoute>
              }
            />
            <Route
              path="/quality-team/incrs/:id"
              element={
                <ShopRoute>
                  <QualityIncrFormPage />
                </ShopRoute>
              }
            />
            <Route
              path="/messages"
              element={
                user && role ? (
                  <MessagesPage userId={user.id} username={username} homePath={defaultHomePath(appRole)} />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="/admin/feedback"
              element={
                can(appRole, 'feedbackInbox') ? (
                  <FeedbackInboxPage />
                ) : role ? (
                  <Navigate to={defaultHomePath(appRole)} replace />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
          </Routes>
        )}
      </main>
    </div>
  )
}

function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <OrganizationProvider>
          <AppRoutes />
        </OrganizationProvider>
      </AuthProvider>
    </ToastProvider>
  )
}

export default App
