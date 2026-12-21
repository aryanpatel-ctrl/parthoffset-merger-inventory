import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Chart as ChartJS,
  CategoryScale, LinearScale, BarElement, LineElement,
  PointElement, ArcElement, RadialLinearScale,
  Tooltip, Legend, Filler
} from "chart.js";
import { Line, Bar, Doughnut, Radar } from "react-chartjs-2";
import apiClient from "../../../api/client";
import "./OverviewDashboard.css";

ChartJS.register(
  CategoryScale, LinearScale, BarElement, LineElement,
  PointElement, ArcElement, RadialLinearScale,
  Tooltip, Legend, Filler
);

import { useNavigate } from "react-router-dom";
import { usePermission } from "../../../hooks/usePermission";
import ProductWiseProgressWidget from "./ProductWiseProgressWidget";

/**
 * The dashboard of the current app's first menu item (owner 2026-12-03: "take that dashboard's features into Home"):
 * pending items, the order-to-delivery pipeline, the product-wise progress (admins), orders received vs completed per
 * day, orders by category, artwork status, how clients place orders, pieces ordered vs produced per month, top clients
 * and the process approval radar. Every figure is the platform's own (GET /dashboard/summary-counts, /chart-stats,
 * /process-approval-stats); none is made up: a figure the user may not read, or that has nothing yet, says so.
 */
const EMPTY = { labels: [], data: [] };
const read = async (path) => {
  try { return (await apiClient.get(path))?.data ?? null; } catch { return null; }
};

const OverviewDashboard = () => {
  const navigate = useNavigate();

  // The product-wise progress for who may read that report (owner 2026-11-21: rights, never a role's name)
  const { hasPermission } = usePermission();
  const isAdminOrSuperAdmin = hasPermission("productWiseProgress_read");

  // A card opens the list it counts
  const handleCardClick = (type) => {
    const routeMap = {
      'order-received': '/admin/order-received',
      'sales-order-booking': '/admin/sales-order-booking',
      'art-work': '/admin/art-work',
      'job-sheet-preparation': '/admin/job-sheet-preparation',
      'job-card-generate': '/admin/manufacturing/production-planning'
    };
    navigate(routeMap[type] || `/admin/${type}`);
  };

  const summary = useQuery({ queryKey: ["dashboard-summary-counts"], queryFn: () => read("/dashboard/summary-counts"), staleTime: 60_000 });
  const charts = useQuery({ queryKey: ["dashboard-chart-stats"], queryFn: () => read("/dashboard/chart-stats"), staleTime: 60_000 });
  const approvals = useQuery({ queryKey: ["dashboard-process-approval"], queryFn: () => read("/dashboard/process-approval-stats"), staleTime: 60_000 });
  const loading = summary.isLoading;
  const show = (v) => (loading ? "−" : v === null || v === undefined ? "–" : v);
  const pendingItems = summary.data?.pendingItems ?? {};
  const totalItems = summary.data?.totalItems ?? {};
  const categoryData = charts.data?.categoryData ?? EMPTY;
  const orderModeStats = charts.data?.orderModeStats ?? EMPTY;
  const artworkStats = charts.data?.artworkStats ?? { labels: ['Pending', 'Approval Pending', 'Approved', 'Correction Required', 'Rejected'], data: [0, 0, 0, 0, 0] };
  const topClients = charts.data?.topClients ?? [];
  const processApprovalStats = approvals.data ?? { labels: ['Foils', 'Emboss', 'Die Drawing', 'Print Plate', 'Coating Plate'], complete: [0, 0, 0, 0, 0], pending: [0, 0, 0, 0, 0] };

  // Orders received vs completed, the last 7 / 14 / 30 days (the server's counts by order date)
  const [ordersRange, setOrdersRange] = useState(7);
  const chartData = useMemo(() => {
    const byDay = new Map((charts.data?.ordersDaily ?? []).map((d) => [d.date, d]));
    const labels = [];
    const received = [];
    const completed = [];
    for (let i = ordersRange - 1; i >= 0; i -= 1) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      // "Dec 21", as TEAM's dashboard
      labels.push(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
      received.push(byDay.get(key)?.received ?? 0);
      completed.push(byDay.get(key)?.completed ?? 0);
    }
    return { labels, received, completed };
  }, [charts.data, ordersRange]);

  // Pieces ordered vs produced, each of the last six months
  const monthly = charts.data?.monthly ?? [];

  // An artwork status bar opens the artworks of that status
  const handleArtworkChartClick = (elements) => {
    if (elements.length > 0) {
      const statusLabel = artworkStats.labels[elements[0].index];
      const tab = { "Approval Pending": "approval_pending", Approved: "approved", "Correction Required": "correction_required", Rejected: "rejected" }[statusLabel] ?? "pending";
      navigate("/admin/art-work", { state: { activeTab: tab } });
    }
  };

  // A radar point opens that process step's list (Complete or Pending)
  const handleRadarChartClick = (elements) => {
    if (elements.length > 0) {
      const { index, datasetIndex } = elements[0];
      const type = { Foils: 'foils', Emboss: 'emboss', 'Die Drawing': 'die-drawing', 'Print Plate': 'printing-plate', 'Coating Plate': 'coating-plate' }[processApprovalStats.labels[index]];
      if (type) navigate(`/admin/${type}`, { state: { activeTab: datasetIndex === 0 ? "complete" : "pending" } });
    }
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        labels: { color: '#64748b', font: { size: 10 }, boxWidth: 10, padding: 8 }
      }
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: '#64748b', font: { size: 10 } } },
      y: { border: { display: false }, grid: { color: '#f1f5f9' }, ticks: { color: '#64748b', font: { size: 10 }, beginAtZero: true } }
    }
  };

  const artworkChartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false }
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: '#64748b', font: { size: 10 } }, offset: true },
      y: { border: { display: false }, grid: { color: '#f1f5f9' }, ticks: { color: '#64748b', font: { size: 10 }, beginAtZero: true } }
    },
    layout: { padding: { right: 10, bottom: 8, left: 5 } }
  };

  const donutOptions = {
    responsive: true,
    maintainAspectRatio: false,
    cutout: "70%",
    plugins: {
      legend: { display: false },
      // "Box: 38%", as TEAM's (its share of the orders; TEAM's printed the count with a % sign)
      tooltip: { callbacks: { label: (c) => { const all = c.dataset.data.reduce((t, x) => t + x, 0) || 1; return ` ${c.label}: ${Math.round((c.parsed / all) * 100)}%`; } } }
    }
  };

  const ordersLineData = {
    labels: chartData.labels,
    datasets: [
      {
        label: 'Orders Received',
        data: chartData.received,
        borderColor: '#3b82f6',
        backgroundColor: 'rgba(59,130,246,0.1)',
        fill: true,
        tension: 0.4,
        pointRadius: 4,
        borderWidth: 2
      },
      {
        label: 'Completed',
        data: chartData.completed,
        borderColor: '#10b981',
        backgroundColor: 'rgba(16,185,129,0.05)',
        fill: true,
        tension: 0.4,
        pointRadius: 4,
        borderWidth: 2,
        borderDash: [5, 3]
      }
    ]
  };

  const categoryDonutData = {
    labels: categoryData.labels,
    datasets: [{
      data: categoryData.data,
      backgroundColor: ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6'],
      borderWidth: 0
    }]
  };

  const artworkBarData = {
    labels: artworkStats.labels,
    datasets: [{
      label: '',
      data: artworkStats.data,
      backgroundColor: ['#f59e0b', '#3b82f6', '#10b981', '#8b5cf6', '#ef4444'],
      borderRadius: 12,
      barThickness: 40,
      categoryPercentage: 0.8,
      barPercentage: 0.9
    }]
  };

  const orderModeData = {
    labels: orderModeStats.labels,
    datasets: [{
      label: '',
      data: orderModeStats.data,
      backgroundColor: ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'],
      borderRadius: 20,
      barThickness: 12
    }]
  };

  const orderModeChartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    indexAxis: 'y',
    plugins: {
      legend: { display: false }
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: '#64748b', font: { size: 10 } } },
      y: { border: { display: false }, grid: { color: '#f1f5f9' }, ticks: { color: '#64748b', font: { size: 10 }, beginAtZero: true } }
    },
    layout: { padding: { right: 45, top: 10, bottom: 10 } }
  };

  const monthlyQtyData = {
    labels: monthly.map((m) => new Date(`${m.month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })),
    datasets: [
      { label: 'Produced (pieces)', data: monthly.map((m) => m.produced), backgroundColor: 'rgba(59,130,246,0.85)', borderRadius: 5, barThickness: 10 },
      { label: 'Ordered (pieces)', data: monthly.map((m) => m.ordered), backgroundColor: 'rgba(16,185,129,0.35)', borderRadius: 5, barThickness: 10 }
    ]
  };

  const radarData = {
    labels: processApprovalStats.labels,
    datasets: [
      { label: 'Complete', data: processApprovalStats.complete, borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,0.08)', borderWidth: 1.5 },
      { label: 'Pending', data: processApprovalStats.pending, borderColor: '#f59e0b', backgroundColor: 'rgba(245,158,11,0.05)', borderWidth: 1.5 }
    ]
  };

  return (
    <div className="db-root">

      {/* ── ALERT ── */}
      {/* <div className="db-alert-strip blue">
        <span className="db-alert-icon">⚠️</span>
        <div className="db-alert-text">
          You have <strong className="blue">{show(pendingItems.orderReceived)} pending orders</strong> awaiting Sales Order Booking and <strong className="blue">{show(pendingItems.artwork)} artworks</strong> waiting for designer approval today.
        </div>
        <div className="db-alert-action">Review Now</div>
      </div> */}

      {/* ── KPI SECTION ── */}
      <div className="db-section-title">📌 Pending Items — Needs Your Attention</div>
      <div className="db-kpi-grid db-kpi-grid-5">
        <div className="db-kpi-card blue clickable-card" onClick={() => handleCardClick('order-received')}>
          <div className="db-kpi-label">Pending Order Receive</div>
          <div className="db-kpi-value">{show(pendingItems.orderReceived)}</div>
          <div className="db-kpi-sub">Orders waiting to be processed</div>
          <div className="db-kpi-icon">📥</div>
        </div>
        <div className="db-kpi-card green clickable-card" onClick={() => handleCardClick('sales-order-booking')}>
          <div className="db-kpi-label">Pending Sales Booking</div>
          <div className="db-kpi-value">{show(pendingItems.salesOrderBooking)}</div>
          <div className="db-kpi-sub">SOB entries to complete</div>
          <div className="db-kpi-icon">📋</div>
        </div>
        <div className="db-kpi-card amber clickable-card" onClick={() => handleCardClick('art-work')}>
          <div className="db-kpi-label">Pending Artwork</div>
          <div className="db-kpi-value">{show(pendingItems.artwork)}</div>
          <div className="db-kpi-sub">Awaiting designer approval</div>
          <div className="db-kpi-icon">🎨</div>
        </div>
        <div className="db-kpi-card red clickable-card" onClick={() => handleCardClick('job-sheet-preparation')}>
          <div className="db-kpi-label">Pending Jobsheet</div>
          <div className="db-kpi-value">{show(pendingItems.jobsheet)}</div>
          <div className="db-kpi-sub">Job sheets to prepare</div>
          <div className="db-kpi-icon">📄</div>
        </div>
        <div className="db-kpi-card purple clickable-card" onClick={() => handleCardClick('job-card-generate')}>
          <div className="db-kpi-label">Pending Jobcard</div>
          <div className="db-kpi-value">{show(pendingItems.jobcard)}</div>
          <div className="db-kpi-sub">Ready to generate jobcard</div>
          <div className="db-kpi-icon">🃏</div>
        </div>
      </div>

      {/* ── PIPELINE SECTION ── */}
      <div className="db-section-title">🔄 Production Pipeline — Order to Delivery Flow</div>
      <div className="db-pipeline-grid db-pipeline-grid-8">
        <div className="db-pipe-head">Step-by-Step Order Journey — Received → Delivered</div>
        <div className="db-pipe-step">
          <div className="db-pipe-num">{show(totalItems.orderReceived)}</div><div className="db-pipe-label">Order<br />Received</div><div className="db-pipe-pending">{show(pendingItems.orderReceived)} Pending</div>
        </div>
        <div className="db-pipe-step">
          <div className="db-pipe-num">{show(totalItems.salesOrderBooking)}</div><div className="db-pipe-label">Sales Order<br />Booking</div><div className="db-pipe-pending">{show(pendingItems.salesOrderBooking)} Pending</div>
        </div>
        <div className="db-pipe-step">
          <div className="db-pipe-num">{show(totalItems.artwork)}</div><div className="db-pipe-label">Artwork<br />Ready</div><div className="db-pipe-pending">{show(pendingItems.artwork)} Pending</div>
        </div>
        <div className="db-pipe-step">
          <div className="db-pipe-num">{show(totalItems.jobsheet)}</div><div className="db-pipe-label">Jobsheet<br />Prepared</div><div className="db-pipe-pending">{show(pendingItems.jobsheet)} Pending</div>
        </div>
        <div className="db-pipe-step">
          <div className="db-pipe-num">{show(totalItems.jobcard)}</div><div className="db-pipe-label">Jobcard<br />Generated</div><div className="db-pipe-pending">{show(pendingItems.jobcard)} Pending</div>
        </div>
        <div
          className="db-pipe-step clickable-card"
          onClick={() => navigate("/admin/order-received", { state: { activeTab: "complete" } })}
          style={{ cursor: "pointer" }}
        >
          <div className="db-pipe-num">{show(totalItems.completedOrders)}</div>
          <div className="db-pipe-label">Completed<br />Orders</div>
          <div className="db-pipe-ok">✔ Done</div>
        </div>
      </div>


      {/* ── PRODUCT-WISE PROGRESS REPORT WIDGET (Admin & Super Admin only) ── */}
      {isAdminOrSuperAdmin && <ProductWiseProgressWidget />}

      {/* ── CHARTS ROW 1 ── */}
      <div className="db-chart-grid-2-1">
        <div className="db-card">
          <div className="db-card-title">
            <span>📈 Orders Received vs Completed — Last {ordersRange} Days</span>
            <select
              className="db-card-select"
              value={ordersRange}
              onChange={(e) => setOrdersRange(Number(e.target.value))}
            >
              <option value={7}>Last 7 Days</option>
              <option value={15}>Last 15 Days</option>
              <option value={30}>Last 30 Days</option>
            </select>
          </div>
          <div className="db-card-subtitle">Daily intake vs completion comparison</div>
          <div style={{ height: 260 }}>
            <Line options={chartOptions} data={ordersLineData} />
          </div>
        </div>
        <div className="db-card">
          <div className="db-card-title">🗂️ Orders by Product Category</div>
          <div className="db-card-subtitle">Which product types are ordered the most</div>
          <div style={{ height: 210 }}>
            <Doughnut options={donutOptions} data={categoryDonutData} />
          </div>
          <div className="db-legend">
            {categoryData.labels.map((lab, i) => (
              <div key={i} className="db-legend-item">
                <div className="db-legend-dot" style={{ background: ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6'][i] }} />
                {lab}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── CHARTS ROW 2 ── */}
      <div className="db-chart-row-3">
        <div className="db-card">
          <div className="db-card-title">🎨 Artwork Status Breakdown</div>
          <div className="db-card-subtitle">Current state of active artworks</div>
          <div style={{ height: 180 }}>
            <Bar
              options={{
                ...artworkChartOptions,
                onClick: (e, elements) => handleArtworkChartClick(elements),
                plugins: {
                  ...artworkChartOptions.plugins,
                  tooltip: {
                    enabled: true,
                    callbacks: {
                      label: (context) => ` ${context.raw} items (Click to view)`
                    }
                  }
                }
              }}
              data={artworkBarData}
            />
          </div>
        </div>
        <div className="db-card">
          <div className="db-card-title">📲 How Clients Place Orders</div>
          <div className="db-card-subtitle">Order channel used by clients</div>
          <div style={{ height: 180 }}>
            <Bar options={orderModeChartOptions} data={orderModeData} />
          </div>
        </div>
        <div className="db-card">
          <div className="db-card-title">📦 Total Units Printed — Monthly</div>
          <div className="db-card-subtitle">Pieces produced (Production Receipts) vs. ordered, each month</div>
          <div style={{ height: 180 }}>
            <Bar options={chartOptions} data={monthlyQtyData} />
          </div>
        </div>
      </div>

      {/* ── BOTTOM GRID ── */}
      <div className="db-bottom-grid">
        <div className="db-card" style={{ flex: 1 }}>
          <div className="db-card-title">🏆 Top Clients by Volume</div>
          <div className="db-card-subtitle">Clients with highest order quantities</div>
          <div className="db-mini-stat-row">
            {!topClients.length && <div className="db-card-subtitle">No orders yet</div>}
            {topClients.map((c, i) => {
              const colors = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'];
              const color = colors[i] || colors[0];

              return (
                <div key={i} className="db-mini-stat">
                  <div className="db-mini-stat-body">
                    <div className="db-mini-stat-label">{c.label}</div>
                    <div className="db-mini-stat-val">{c.val}</div>
                    <div className="db-mini-stat-bar"><div className="db-mini-stat-fill" style={{ width: `${c.width || c.w}%`, background: color }} /></div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="db-card">
          <div className="db-card-title">⚙️ Process Approval Status</div>
          <div className="db-card-subtitle">Status of prepress activities (Click points to view lists)</div>
          <div style={{ height: 340 }}>
            <Radar
              data={radarData}
              options={{
                ...chartOptions,
                onClick: (e, elements) => handleRadarChartClick(elements),
                plugins: {
                  ...chartOptions.plugins,
                  tooltip: {
                    enabled: true,
                    callbacks: {
                      label: (context) => {
                        const datasetLabel = context.dataset.label;
                        const processName = context.label;
                        const isSentModule = processName === 'Foils' || processName === 'Emboss';
                        const displayStatus = (datasetLabel === 'Complete' && isSentModule) ? 'Sent' : datasetLabel;
                        return ` ${displayStatus}: ${context.raw} items`;
                      }
                    }
                  }
                },
                scales: {
                  r: {
                    angleLines: { color: "#f1f5f9" },
                    grid: { color: "#f1f5f9" },
                    ticks: { display: false },
                    pointLabels: {
                      font: { size: 10, weight: "600" },
                      color: "#64748b",
                    },
                  },
                },
              }}
            />
          </div>
          
          {/* New Individual Process Access Section */}
          <div style={{ marginTop: '20px', borderTop: '1px solid #f1f5f9', paddingTop: '15px' }}>
            <div style={{ fontSize: '11px', fontWeight: '700', color: '#94a3b8', textTransform: 'uppercase', marginBottom: '12px', letterSpacing: '0.5px' }}>
              Quick Access by Process
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: '10px' }}>
              {[
                { label: 'Foils', route: 'foils', idx: 0, hasDraft: true, completeLabel: 'Sent' },
                { label: 'Emboss', route: 'emboss', idx: 1, hasDraft: true, completeLabel: 'Sent' },
                { label: 'Die Drawing', route: 'die-drawing', idx: 2, hasDraft: false, completeLabel: 'Completed' },
                { label: 'Print Plate', route: 'printing-plate', idx: 3, hasDraft: false, completeLabel: 'Completed' },
                { label: 'Coating', route: 'coating-plate', idx: 4, hasDraft: false, completeLabel: 'Completed' }
              ].map((item, i) => (
                <div key={i} style={{ background: '#f8fafc', padding: '10px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', fontWeight: '700', color: '#275B9B', marginBottom: '8px' }}>{item.label}</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <div 
                      onClick={() => navigate(`/admin/${item.route}`, { state: { activeTab: "pending" } })}
                      style={{ fontSize: '11px', cursor: 'pointer', color: '#f59e0b', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '5px' }}
                      className="hover-opacity"
                    >
                      <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#f59e0b' }}></span>
                      {processApprovalStats.pending[item.idx] || 0} Pending
                    </div>
                    {item.hasDraft && (
                      <div 
                        onClick={() => navigate(`/admin/${item.route}`, { state: { activeTab: "draft" } })}
                        style={{ fontSize: '11px', cursor: 'pointer', color: '#3b82f6', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '5px' }}
                        className="hover-opacity"
                      >
                        <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#3b82f6' }}></span>
                        {processApprovalStats.draft?.[item.idx] || 0} Draft
                      </div>
                    )}
                    <div 
                      onClick={() => navigate(`/admin/${item.route}`, { state: { activeTab: "complete" } })}
                      style={{ fontSize: '11px', cursor: 'pointer', color: '#10b981', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '5px' }}
                      className="hover-opacity"
                    >
                      <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#10b981' }}></span>
                      {processApprovalStats.complete[item.idx] || 0} {item.completeLabel || 'Completed'}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>


    </div>
  );
};

export default OverviewDashboard;
