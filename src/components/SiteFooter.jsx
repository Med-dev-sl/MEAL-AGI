import Brand from './Brand.jsx'

function SiteFooter() {
  return (
    <footer className="site-footer">
      <Brand />
      <p className="footer-note">
        Project management · Offline data collection · AI-assisted MEAL
      </p>
      <div className="footer-links">
        <a href="#platform">Platform</a>
        <a href="#principles">Principles</a>
        <a href="#top">Back to top</a>
      </div>
    </footer>
  )
}

export default SiteFooter
