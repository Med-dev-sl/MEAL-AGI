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

      <a className="header-cta" href="#platform">
        See how it works
        <ArrowIcon />
      </a>
    </header>
  )
}

export default SiteHeader
