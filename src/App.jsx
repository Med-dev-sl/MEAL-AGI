import SiteFooter from './components/SiteFooter.jsx'
import SiteHeader from './components/SiteHeader.jsx'
import HeroSection from './components/HeroSection.jsx'
import PlatformSection from './components/PlatformSection.jsx'
import PrinciplesSection from './components/PrinciplesSection.jsx'
import './App.css'

function App() {
  return (
    <>
      <SiteHeader />
      <main>
        <HeroSection />
        <PlatformSection />
        <PrinciplesSection />
      </main>
      <SiteFooter />
    </>
  )
}

export default App
