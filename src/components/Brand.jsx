import logo from '../assets/icons.svg'

function Brand() {
  return (
    <a className="brand" href="#top" aria-label="MEAL AGI home">
      <img className="brand-logo" src={logo} alt="" />
      <span className="brand-name">
        MEAL<span>·</span>AGI
      </span>
    </a>
  )
}

export default Brand
