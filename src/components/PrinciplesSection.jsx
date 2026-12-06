const principles = [
  {
    title: 'Made for field teams',
    description: 'Build data tools around the work MEAL Officers actually do.',
  },
  {
    title: 'Ready for offline work',
    description: 'Keep collecting in the field, even when connectivity drops.',
  },
  {
    title: 'AI with people in control',
    description: 'Use faster analysis to inform decisions, not replace judgment.',
  },
]

function PrinciplesSection() {
  return (
    <section
      className="principles-section section-shell"
      id="principles"
      aria-labelledby="principles-title"
    >
      <div className="principles-inner">
        <div>
          <p className="section-kicker">More time for your mission</p>
          <h2 id="principles-title">
            Less time cleaning data. More time creating change.
          </h2>
          <p className="principles-copy">
            Give your organization a simpler path from fieldwork to evidence,
            learning, and meaningful decisions—with your team in control.
          </p>
        </div>
        <ol className="principle-list">
          {principles.map((principle, index) => (
            <li key={principle.title}>
              <span className="principle-index">
                0{index + 1}
              </span>
              <div>
                <strong>{principle.title}</strong>
                <span>{principle.description}</span>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}

export default PrinciplesSection
