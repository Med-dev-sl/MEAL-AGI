const pillars = [
  {
    number: '01',
    title: 'Manage projects',
    description:
      'Keep project plans, activities, indicators, and progress in one place.',
  },
  {
    number: '02',
    title: 'Build custom apps',
    description:
      'Create data-collection forms shaped around your projects and field teams.',
  },
  {
    number: '03',
    title: 'Collect in the field',
    description:
      'Let MEAL Officers capture responses offline and sync when connected.',
  },
  {
    number: '04',
    title: 'Analyze with AI',
    description:
      'Speed up data cleaning and surface patterns for meaningful decisions.',
  },
]

function PlatformSection() {
  return (
    <>
      <section
        className="platform-section section-shell"
        id="platform"
        aria-labelledby="platform-title"
      >
        <div className="section-heading">
          <p className="section-kicker">One connected platform</p>
          <h2 id="platform-title">From project plans to practical insight.</h2>
          <p>
            Bring project management, field data collection, and AI-assisted
            analysis together—without losing days to manual data wrangling.
          </p>
        </div>
        <div className="pillar-grid">
          {pillars.map((pillar) => (
            <article className="pillar-card" key={pillar.number}>
              <span className="pillar-number">{pillar.number}</span>
              <h3>{pillar.title}</h3>
              <p>{pillar.description}</p>
            </article>
          ))}
        </div>
      </section>

      <section
        className="approach-strip section-shell"
        id="approach"
        aria-label="How the MEAL approach works"
      >
        <span>Design forms for your project.</span>
        <span>Collect data online or offline.</span>
        <span>Analyze, learn, and act sooner.</span>
      </section>
    </>
  )
}

export default PlatformSection
