import { companyLogoUrl } from '../lib/companyBranding'
import { useOrganization } from '../contexts/OrganizationContext'

type CompanySwitcherProps = {
  /** Extra class for layout variants (e.g. dashboard banner, mobile top bar). */
  className?: string
  /** Compact control for tight header slots. */
  compact?: boolean
}

/** Header company name / switcher. Hidden when multi-company is not enabled. */
export function CompanySwitcher({ className, compact = false }: CompanySwitcherProps = {}) {
  const {
    orgsEnabled,
    isLocalOrganizations,
    loading,
    switchableOrganizations,
    activeOrganization,
    setActiveOrganizationId,
  } = useOrganization()

  if (!orgsEnabled || loading) return null
  if (!activeOrganization && switchableOrganizations.length === 0) return null

  const localTitle = isLocalOrganizations
    ? ' (local demo — will not delete live JS Valve data)'
    : ''
  const rootClass = [
    'company-switcher',
    compact ? 'company-switcher--compact' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  if (switchableOrganizations.length <= 1) {
    if (!activeOrganization) return null
    const activeLogo = companyLogoUrl(activeOrganization)
    return (
      <div
        className={`${rootClass} company-switcher--single`}
        title={`${activeOrganization.name}${localTitle}`}
      >
        {activeLogo ? (
          <img src={activeLogo} alt="" className="company-switcher-logo" />
        ) : null}
        <span className="company-switcher-name">{activeOrganization.name}</span>
      </div>
    )
  }

  const switcherTitle = `Switch between companies you can access${localTitle}`

  return (
    <div
      className={`${rootClass} company-switcher--multi`}
      role="group"
      aria-label="Active company"
      title={switcherTitle}
    >
      <span className="company-switcher-heading">Company</span>
      <div className="company-switcher-options">
        {switchableOrganizations.map((org) => {
          const logo = companyLogoUrl(org)
          const isActive = org.id === activeOrganization?.id
          return (
            <button
              key={org.id}
              type="button"
              className={`company-switcher-option${isActive ? ' is-active' : ''}`}
              aria-pressed={isActive}
              onClick={() => setActiveOrganizationId(org.id)}
            >
              {logo ? <img src={logo} alt="" className="company-switcher-logo" /> : null}
              <span>{org.name}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
