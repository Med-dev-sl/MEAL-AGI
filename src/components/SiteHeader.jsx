import ArrowIcon from './ArrowIcon.jsx'
import Brand from './Brand.jsx'

function SiteHeader() {
  return (
    <header className="site-header" id="top">
      <Brand />

      <nav className="primary-nav" aria-label="Main navigation">
        <a href="#platform">Platform</a>
        <a href="#approach">How it works</a>
        <a href="#principles">For MEAL teams</a>
      </nav>

      <div className="header-actions">
        <a className="header-login" href="/organization/ai-assistant">
          Workspace AI
        </a>
        <a className="header-login" href="/login">
          Sign in
        </a>
        <a className="header-cta" href="/signup">
          Create account
          <ArrowIcon />
        </a>
      </div>
    </header>
  )
}

export default SiteHeader
