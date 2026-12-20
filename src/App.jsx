import { useEffect } from 'react'
import SiteFooter from './components/SiteFooter.jsx'
import SiteHeader from './components/SiteHeader.jsx'
import HeroSection from './components/HeroSection.jsx'
import PlatformSection from './components/PlatformSection.jsx'
import PrinciplesSection from './components/PrinciplesSection.jsx'
import AdminDashboard from './components/AdminDashboard.jsx'
import AuthPage from './components/AuthPage.jsx'
import ChangePasswordPage from './components/ChangePasswordPage.jsx'
import PlatformInvitationNotice from './components/PlatformInvitationNotice.jsx'
import OrganizationInvitationAccept from './components/OrganizationInvitationAccept.jsx'
import PlatformStaffConsole from './components/PlatformStaffConsole.jsx'
import PlatformConfiguration from './components/PlatformConfiguration.jsx'
import OrganizationAiAssistant from './components/OrganizationAiAssistant.jsx'
import SupportAccess from './components/SupportAccess.jsx'
import IntegrationsAI from './components/IntegrationsAI.jsx'
import FeatureReleaseControls from './components/FeatureReleaseControls.jsx'
import OrganizationWorkspace from './components/OrganizationWorkspace.jsx'
import './App.css'

function App() {
  const path = window.location.pathname
  useEffect(() => {
    if (path === '/login') {
      document.title = 'Sign in — MEAL AGI'
    } else if (path === '/signup') {
      document.title = 'Request account access — MEAL AGI'
    } else if (path === '/change-password') {
      document.title = 'Create a new password — MEAL AGI'
    } else if (path === '/dashboard') {
      document.title = 'Superadmin dashboard — MEAL AGI'
    } else if (path === '/workspace') {
      document.title = 'NGO workspace — MEAL AGI'
    } else if (path === '/platform/invitations/accept') {
      document.title = 'Platform invitation — MEAL AGI'
    } else if (path === '/organization/invitations/accept') {
      document.title = 'Workspace invitation — MEAL AGI'
    } else if (path === '/platform/login') {
      document.title = 'Platform staff sign-in — MEAL AGI'
    } else if (path === '/platform/console') {
      document.title = 'Platform staff access — MEAL AGI'
    } else if (path === '/platform/support') {
      document.title = 'Support access — MEAL AGI'
    } else if (path === '/platform/configuration') {
      document.title = 'Platform configuration — MEAL AGI'
    } else if (path === '/platform/integrations') {
      document.title = 'Integrations and AI settings — MEAL AGI'
    } else if (path === '/platform/releases') {
      document.title = 'Feature and release controls — MEAL AGI'
    } else if (path === '/organization/ai-assistant') {
      document.title = 'AI-assisted narrative review — MEAL AGI'
    }
  }, [path])

  if (path === '/dashboard') return <AdminDashboard />
  if (path === '/change-password') return <ChangePasswordPage />
  if (path === '/workspace') return <OrganizationWorkspace />
  if (path === '/platform/invitations/accept') return <PlatformInvitationNotice />
  if (path === '/organization/invitations/accept') return <OrganizationInvitationAccept />
  if (path === '/platform/login') return <AuthPage mode="login" />
  if (path === '/platform/console') return <PlatformStaffConsole />
  if (path === '/platform/support') {
    return (
      <main className="platform-access-page">
        <section>
          <a href="/platform/console">Back to platform staff access</a>
          <SupportAccess />
        </section>
      </main>
    )
  }
  if (path === '/platform/configuration') {
    return (
      <main className="platform-access-page">
        <section>
          <a href="/platform/console">Back to platform staff access</a>
          <PlatformConfiguration />
        </section>
      </main>
    )
  }
  if (path === '/platform/integrations') {
    return (
      <main className="platform-access-page">
        <section>
          <a href="/platform/console">Back to platform staff access</a>
          <IntegrationsAI />
        </section>
      </main>
    )
  }
  if (path === '/platform/releases') {
    return (
      <main className="platform-access-page">
        <section>
          <a href="/platform/console">Back to platform staff access</a>
          <FeatureReleaseControls />
        </section>
      </main>
    )
  }
  if (path === '/organization/ai-assistant') {
    return <OrganizationAiAssistant />
  }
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
