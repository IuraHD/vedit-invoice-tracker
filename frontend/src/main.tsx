import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import type { DemoUser, DashboardData } from './api'
import { Link, LoadMessage, PageTitle, useData, useLocation } from './common'
import { Dashboard } from './dashboard'
import { Intake } from './intake'
import { Approvals, Register } from './register'
import { Review } from './review'
import './styles.css'

const roleNames: Record<DemoUser['role'], string> = { ap: 'Accounts Payable', approver: 'Approver', viewer: 'Read only' }
const navigation = [{ title: 'Dashboard', path: '/' }, { title: 'Register', path: '/register' }, { title: 'My approvals', path: '/approvals' }]
const storedIdentity = 'vedit-demo-user'

function reviewOrigin(param: string | null) {
  if (param === '/' || param === '/approvals' || param === '/register' || param?.startsWith('/register?')) return param
  return '/register'
}

function InvoiceApp({ user, pathname, location }: { user: DemoUser; pathname: string; location: string }) {
  if (pathname === '/') return <Dashboard user={user.id} />
  if (pathname === '/register' || pathname === '/approvals') return <ReportPage user={user} pathname={pathname} location={location} />
  if (pathname === '/register/log') return <Intake key={user.id} user={user} />
  const match = /^\/invoices\/([^/]+)(\/original)?$/.exec(pathname)
  if (match) {
    const from = reviewOrigin(new URLSearchParams(location.split('?')[1]).get('from'))
    try {
      const id = decodeURIComponent(match[1])
      return <Review key={`${user.id}:${pathname}`} id={id} user={user.id} from={from} original={Boolean(match[2])} />
    } catch {
      return <PageTitle title="Invalid invoice reference" />
    }
  }
  return <PageTitle title="Page not found"><Link className="button primary" to="/">Back to dashboard</Link></PageTitle>
}

function ReportPage({ user, pathname, location }: { user: DemoUser; pathname: string; location: string }) {
  const { data } = useData<DashboardData>('/dashboard', user.id)
  return pathname === '/register'
    ? <Register user={user} location={location} asOf={data?.as_of} />
    : <Approvals key={user.id} user={user} asOf={data?.as_of} />
}

function App() {
  const location = useLocation()
  const [pathname] = location.split('?')
  const [userId, setUserId] = useState(() => localStorage.getItem(storedIdentity) ?? 'ben')
  const { data: users, error } = useData<DemoUser[]>('/users', null)
  const user = users?.find(candidate => candidate.id === userId) ?? users?.[0]
  const from = reviewOrigin(new URLSearchParams(location.split('?')[1]).get('from'))
  const activeSection = pathname.startsWith('/invoices/') ? from.split('?')[0]
    : pathname.startsWith('/register') ? '/register' : pathname

  return <>
    <a className="skip-link" href="#content">Skip to content</a>
    <header className="header">
      <div className="header-inner">
        <Link className="brand" to="/" aria-label="VEDIT Invoice tracker dashboard"><span>VEDIT</span><span>Invoice tracker</span></Link>
        <nav className="navigation" aria-label="Main navigation">
          {navigation.map(item => <Link key={item.path} to={item.path} aria-current={activeSection === item.path ? 'page' : undefined}>{item.title}</Link>)}
        </nav>
        <div className="demo-identity">
          <label htmlFor="demo-user">Demo user</label>
          <select id="demo-user" disabled={!user} value={user?.id ?? ''} onChange={event => {
            setUserId(event.target.value)
            localStorage.setItem(storedIdentity, event.target.value)
          }}>
            {!user && <option value="">Loading users…</option>}
            {users?.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} · {roleNames[candidate.role]}</option>)}
          </select>
        </div>
      </div>
    </header>
    <main id="content" className="main" tabIndex={-1}>
      {user ? <InvoiceApp user={user} pathname={pathname} location={location} />
        : <><PageTitle title="Performance dashboard" /><LoadMessage error={error} /></>}
    </main>
  </>
}

createRoot(document.getElementById('root')!).render(<App />)
