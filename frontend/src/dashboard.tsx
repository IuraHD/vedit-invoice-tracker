import type { DashboardData, Invoice } from './api'
import { date, Link, invoicePath, LoadMessage, mean, month, PageTitle, Status, Table, useData } from './common'
import type { Column } from './common'

function Trend({ data }: { data: DashboardData }) {
  const width = 430
  const left = 29
  const right = width - 13
  const top = 19
  const bottom = 124
  const maxValue = Math.max(8, ...data.trend.map(point => point.average_approval_days ?? 0))
  const topTick = Math.ceil(maxValue / 2) * 2
  const y = (value: number) => bottom - value / topTick * (bottom - top)
  const x = (index: number) => left + (index + 0.5) / data.trend.length * (right - left)
  const description = data.trend.map(point => `${month(point.month)}: ${point.average_approval_days === null ? 'no approvals' : `${mean(point.average_approval_days)} days`}`).join(', ')

  return <figure className="trend">
    <figcaption><h3>Average approval time</h3><p>Working days</p></figcaption>
    <svg viewBox={`0 0 ${width} 157`} role="img" aria-label={`Monthly average approval time. ${description}. Target ${data.target_days} working days.`}>
      {[0, topTick / 2, topTick].map(value => <g key={value}>
        <line className="grid-line" x1={left} x2={right} y1={y(value)} y2={y(value)} />
        <text className="chart-axis" x="7" y={y(value) + 4}>{value}</text>
      </g>)}
      <line className="target-line" x1={left} x2="296" y1={y(data.target_days)} y2={y(data.target_days)} />
      <text className="chart-axis" x="301" y={y(data.target_days) + 4}>Target: {data.target_days} days</text>
      {data.trend.map((point, index) => {
        const value = point.average_approval_days
        const previous = data.trend[index - 1]?.average_approval_days
        return <g key={point.month}>
          {value !== null && previous != null && <line className="trend-line" x1={x(index - 1)} x2={x(index)} y1={y(previous)} y2={y(value)} />}
          {value !== null && <>
            <circle className="trend-point" cx={x(index)} cy={y(value)} r="4.1" />
            <text className="chart-value" x={x(index)} y={y(value) - 10} textAnchor="middle">{mean(value)}</text>
          </>}
          <text className="chart-axis chart-month" x={x(index)} y="148" textAnchor="middle">{month(point.month, true)}</text>
        </g>
      })}
    </svg>
  </figure>
}

const recentColumns: Column<Invoice>[] = [
  { title: 'Invoice', className: 'nowrap', cell: row => <Link className="invoice-link" to={invoicePath(row.invoice_id, '/')}>{row.invoice_number}</Link> },
  { title: 'Received', className: 'nowrap', cell: row => date(row.date_received, true) },
  { title: 'Supplier', cell: row => row.supplier },
  { title: 'Status', className: 'nowrap', cell: row => <Status status={row.status} /> },
]

export function Dashboard({ user }: { user: string }) {
  const { data, error } = useData<DashboardData>('/dashboard', user)
  if (!data) return <><PageTitle title="Performance dashboard" /><LoadMessage error={error} /></>

  const kpis = [
    { title: 'Approved this month', value: data.approved_this_month, view: 'approved_this_month' },
    { title: 'Under query', value: data.under_query, view: 'under_query' },
    { title: 'Overdue', note: '>2 working days', value: data.overdue, view: 'overdue' },
  ]

  return <>
    <PageTitle title="Performance dashboard" subtitle={<>{month(data.as_of)} <span className="separator">/</span> Both sites <span className="separator">·</span> As at {date(data.as_of, true)}</>} />
    <div className="metrics">
      {kpis.map(kpi => <Link key={kpi.view} className="metric" to={`/register?view=${kpi.view}`}>
        <span className="metric-title">{kpi.title}{kpi.note && <span className="metric-note"> · {kpi.note}</span>}</span>
        <strong>{kpi.value}</strong>
      </Link>)}
    </div>
    <Link className="performance" to="/register?view=approval_time">
      <div><h2>Average approval time</h2><strong>{mean(data.average_approval_days)}{data.average_approval_days === null ? '' : ' working days'}</strong></div>
      <div className="benchmarks"><div><span>Target</span> {mean(data.target_days)} days</div><div><span>Baseline</span> {mean(data.baseline_days)} days</div></div>
      <div className="target-result">
        <strong className={data.on_target == null ? '' : data.on_target ? 'on-target' : 'off-target'}>
          {data.on_target == null ? 'No approvals this month' : data.on_target ? 'On target' : 'Off target'}
        </strong>
        <p>SLA met at ≤{mean(data.target_days)} days</p>
      </div>
    </Link>
    <section className="dashboard-lower" aria-labelledby="recent-title">
      <h2 id="recent-title">Recent invoices</h2>
      <div className="recent-and-chart">
        <div>
          {data.recent.length
            ? <Table rows={data.recent} columns={recentColumns} rowKey={row => row.invoice_id} caption="Recent invoices" compact />
            : <p className="notice">No invoices received by this reporting date.</p>}
          <Link className="button primary see-more" to="/register">See more</Link>
        </div>
        <Trend data={data} />
      </div>
      <div className="site-averages">
        <span>Average by site</span>
        {data.site_averages.map(site => <span className="site-average" key={site.site}>
          {site.site} <strong>{mean(site.average_approval_days)}{site.average_approval_days === null ? '' : ' days'}</strong>
        </span>)}
      </div>
    </section>
  </>
}
