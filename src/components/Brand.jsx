import logo from '../assets/icons.svg'

function Brand({ href = '#top' }) {
  return (
    <a className="brand" href={href} aria-label="MEAL AGI home">
      <img className="brand-logo" src={logo} alt="" />
      <span className="brand-name">
        MEAL<span>·</span>AGI
      </span>
    </a>
  )
}

export default Brand
