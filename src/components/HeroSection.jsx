import ArrowIcon from './ArrowIcon.jsx'

const practices = [
  { className: 'forms', label: 'Build forms' },
  { className: 'offline', label: 'Collect offline' },
  { className: 'analyze', label: 'AI analysis' },
  { className: 'learn', label: 'Learn & adapt' },
]

function HeroSection() {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-copy">
        <p className="eyebrow">
          <span className="eyebrow-dot" aria-hidden="true" />
          Built for NGO and MEAL teams
        </p>
        <h1 id="hero-title">
          Turn field data into <em>better decisions.</em>
        </h1>
        <p className="hero-description">
          Manage projects, build custom data-collection apps, and gather
          responses offline. MEAL AGI uses AI to help clean and analyze your
          data, so your team can spend less time in spreadsheets and more time
          acting on what it learns.
        </p>
        <div className="hero-actions">
          <a className="button button-primary" href="#platform">
            Explore the platform
            <ArrowIcon />
          </a>
          <a className="button button-secondary" href="#approach">
            How it works
          </a>
        </div>
        <div className="hero-caption">
          <span className="caption-rule" aria-hidden="true" />
          From field collection to meaningful action
        </div>
      </div>

      <div
        className="hero-visual"
        role="img"
        aria-label="A project workflow connects custom forms, offline data collection, AI analysis, and learning."
      >
        <div className="visual-topline">
          <span>Your MEAL workflow</span>
          <span className="visual-live">Offline ready</span>
        </div>
        <div className="loop-graphic" aria-hidden="true">
          <div className="loop-ring loop-ring-outer" />
          <div className="loop-ring loop-ring-inner" />
          <div className="loop-center">
            <strong>MEAL</strong>
            <span>for impact</span>
          </div>
          {practices.map((practice) => (
            <span
              className={`loop-node loop-node-${practice.className}`}
              key={practice.className}
            >
              {practice.label}
            </span>
          ))}
        </div>
        <div className="visual-bottomline">
          <span>One connected workflow</span>
          <strong>Field → Insight</strong>
        </div>
      </div>
    </section>
  )
}

export default HeroSection
