import { useEffect } from 'react'
import SiteFooter from './components/SiteFooter.jsx'
import SiteHeader from './components/SiteHeader.jsx'
import HeroSection from './components/HeroSection.jsx'
import PlatformSection from './components/PlatformSection.jsx'
import PrinciplesSection from './components/PrinciplesSection.jsx'
import AdminDashboard from './components/AdminDashboard.jsx'
import AuthPage from './components/AuthPage.jsx'
import PlatformInvitationNotice from './components/PlatformInvitationNotice.jsx'
import PlatformLogin from './components/PlatformLogin.jsx'
import PlatformStaffConsole from './components/PlatformStaffConsole.jsx'
import './App.css'

function App() {
  const path = window.location.pathname
  useEffect(() => {
    if (path === '/login') {
      document.title = 'Sign in — MEAL AGI'
    } else if (path === '/signup') {
      document.title = 'Request account access — MEAL AGI'
    } else if (path === '/dashboard') {
      document.title = 'Superadmin dashboard — MEAL AGI'
    } else if (path === '/platform/invitations/accept') {
      document.title = 'Platform invitation — MEAL AGI'
    } else if (path === '/platform/login') {
      document.title = 'Platform staff sign-in — MEAL AGI'
    } else if (path === '/platform/console') {
      document.title = 'Platform staff access — MEAL AGI'
    }
  }, [path])

  if (path === '/dashboard') return <AdminDashboard />
  if (path === '/platform/invitations/accept') return <PlatformInvitationNotice />
  if (path === '/platform/login') return <PlatformLogin />
  if (path === '/platform/console') return <PlatformStaffConsole />
  if (path === '/login' || path === '/signup') {
    return <AuthPage mode={path === '/signup' ? 'signup' : 'login'} />
  }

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
