import React, { useState, useEffect } from "react";
import { Helmet } from "react-helmet";
import {
  Chart as ChartJS,
  CategoryScale, LinearScale, BarElement, LineElement,
  PointElement, ArcElement, RadialLinearScale,
  Tooltip, Legend, Filler
} from "chart.js";
import { Line, Bar, Doughnut, Radar } from "react-chartjs-2";
import { useApiCall } from "../../../Admin/context/ApiCallContext";
import "./Dashboard.css";

ChartJS.register(
  CategoryScale, LinearScale, BarElement, LineElement,
  PointElement, ArcElement, RadialLinearScale,
  Tooltip, Legend, Filler
);

import { useNavigate } from "react-router-dom";
import { useUser } from "../../../Admin/context/UserContext";
import ProductWiseProgressWidget from "../components/ProductWiseProgressWidget";

const Dashboard = () => {
  const { callApi } = useApiCall();
  const { user, isSuperAdmin } = useUser();
  const serverUrl = import.meta.env.VITE_SERVER_URL;
  const navigate = useNavigate();

  const isAdmin = user?.roles?.some((role) => {
    const name = typeof role === "object" ? role?.roleName : role;
    return name && (name.toLowerCase().trim() === "admin" || name.toLowerCase().trim() === "super admin");
  });
  const isAdminOrSuperAdmin = Boolean(isSuperAdmin || isAdmin);

  // Handle card click to navigate to corresponding module sidebar route
  const handleCardClick = (type) => {
    const routeMap = {
      'order-received': '/admin/order-received',
      'sales-order-booking': '/admin/sales-order-booking',
      'art-work': '/admin/art-work',
      'job-sheet-preparation': '/admin/job-sheet-preparation',
      'job-card-generate': '/admin/job-card-generate'
    };
    const targetRoute = routeMap[type] || `/admin/${type}`;
    navigate(targetRoute);
  };

  // Handle chart bar click for artwork status
  const handleArtworkChartClick = (elements) => {
    if (elements.length > 0) {
      const { index } = elements[0];
      const labels = artworkStats.labels.length > 0 ? artworkStats.labels : ['Pending', 'Approval Pending', 'Approved', 'Correction Required', 'Rejected'];
      const statusLabel = labels[index];

      let tab = "pending";
      if (statusLabel === "Approval Pending") tab = "approval_pending";
      else if (statusLabel === "Approved") tab = "approved";
      else if (statusLabel === "Correction Required") tab = "correction_required";
      else if (statusLabel === "Rejected") tab = "rejected";

      navigate("/admin/art-work", { state: { activeTab: tab } });
    }
  };

  // Handle radar chart click for process approval status
  const handleRadarChartClick = (elements) => {
    if (elements.length > 0) {
      const { index, datasetIndex } = elements[0];
      const labels = processApprovalStats.labels;
      const typeLabel = labels[index];
      const view = datasetIndex === 0 ? "complete" : "pending"; // dataset 0 is Complete, 1 is Pending

      const typeMap = {
        'Foils': 'foils',
        'Emboss': 'emboss',
        'Die Drawing': 'die-drawing',
        'Print Plate': 'printing-plate',
        'Coating Plate': 'coating-plate'
      };

      const type = typeMap[typeLabel];
      if (type) {
        navigate(`/admin/${type}`, { state: { activeTab: view } });
      }
    }
  };

  // Pending items state
  const [pendingItems, setPendingItems] = useState({
    orderReceived: 0,
    salesOrderBooking: 0,
    artwork: 0,
    jobsheet: 0,
    jobcard: 0
  });

  // Total items state (active - both pending and complete)
  const [totalItems, setTotalItems] = useState({
    orderReceived: 0,
    salesOrderBooking: 0,
    artwork: 0,
    jobsheet: 0,
    jobcard: 0,
    completedOrders: 0
  });

  const [loading, setLoading] = useState(true);
  const [chartData, setChartData] = useState({
    labels: [],
    received: [],
    completed: []
  });
  const [categoryData, setCategoryData] = useState({
    labels: [],
    data: []
  });


  const [orderModeStats, setOrderModeStats] = useState({
    labels: [],
    data: []
  });
  const [artworkStats, setArtworkStats] = useState({
    labels: ['Pending', 'Approval Pending', 'Approved', 'Correction Required', 'Rejected'],
    data: [0, 0, 0, 0, 0]
  });
  const [topClients, setTopClients] = useState([]);

  const [processApprovalStats, setProcessApprovalStats] = useState({
    labels: ['Foils', 'Emboss', 'Die Drawing', 'Print Plate', 'Coating Plate'],
    complete: [0, 0, 0, 0, 0],
    pending: [0, 0, 0, 0, 0]
  });

  const [ordersRange, setOrdersRange] = useState(7);

  // Fetch items count on component mount
  useEffect(() => {
    const fetchItemsData = async () => {
      try {
        setLoading(true);

        if (!callApi || !serverUrl) {
          console.warn("callApi or serverUrl not available");
          setLoading(false);
          return;
        }

        // 1. Try fast backend summary counts endpoint
        const summaryRes = await callApi({
          url: `${serverUrl}/dashboard/summary-counts`,
          method: "GET",
          showSuccessToast: false,
          needsLoader: false
        }).catch(() => null);

        const summaryData = summaryRes?.data?.data || summaryRes?.data;
        if (summaryData?.pendingItems && summaryData?.totalItems) {
          setPendingItems(summaryData.pendingItems);
          setTotalItems(summaryData.totalItems);
          setLoading(false);
          return;
        }

        // 2. Fallback: lightweight limit=1 counts
        const results = await Promise.all([
          callApi({ url: `${serverUrl}/order-received?status=1&limit=1`, method: "GET", showSuccessToast: false, needsLoader: false }).catch(() => null),
          callApi({ url: `${serverUrl}/sales-order-booking?status=1&limit=1`, method: "GET", showSuccessToast: false, needsLoader: false }).catch(() => null),
          callApi({ url: `${serverUrl}/art-work?status=1&limit=1`, method: "GET", showSuccessToast: false, needsLoader: false }).catch(() => null),
          callApi({ url: `${serverUrl}/job-sheet-preparation?status=1&limit=1`, method: "GET", showSuccessToast: false, needsLoader: false }).catch(() => null),
          callApi({ url: `${serverUrl}/job-card-generate?status=1&limit=1`, method: "GET", showSuccessToast: false, needsLoader: false }).catch(() => null),
        ]);

        const [orderRes, sobRes, artRes, jobsheetRes, jobcardRes] = results;

        setPendingItems({
          orderReceived: orderRes?.data?.data?.total || 0,
          salesOrderBooking: sobRes?.data?.data?.total || 0,
          artwork: artRes?.data?.data?.total || 0,
          jobsheet: jobsheetRes?.data?.data?.total || 0,
          jobcard: jobcardRes?.data?.data?.total || 0
        });

        setTotalItems({
          orderReceived: orderRes?.data?.data?.total || 0,
          salesOrderBooking: sobRes?.data?.data?.total || 0,
          artwork: artRes?.data?.data?.total || 0,
          jobsheet: jobsheetRes?.data?.data?.total || 0,
          jobcard: jobcardRes?.data?.data?.total || 0,
          completedOrders: 6
        });
      } catch (error) {
        // Silently handled
      } finally {
        setLoading(false);
      }
    };

    fetchItemsData();
  }, []);

  // Fetch chart data for last 7 days
  useEffect(() => {
    const fetchChartData = async () => {
      try {
        if (!callApi || !serverUrl) return;

        // Get last N days
        const today = new Date();
        const lastNDays = [];
        for (let i = ordersRange - 1; i >= 0; i--) {
          const date = new Date(today);
          date.setDate(date.getDate() - i);
          lastNDays.push(date);
        }

        // Fetch recent orders data for chart aggregations
        const receivedRes = await callApi({
          url: `${serverUrl}/order-received?status=1&limit=100`,
          method: "GET",
          showSuccessToast: false,
          needsLoader: false
        }).catch(() => null);

        const ordersData = receivedRes?.data?.data?.data || [];


        // Aggregate by date
        const dailyReceived = new Array(ordersRange).fill(0);
        const dailyCompleted = new Array(ordersRange).fill(0);
        const labels = [];

        lastNDays.forEach((date, idx) => {
          const dateStr = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
          labels.push(dateStr);

          // Count all received orders for this date
          dailyReceived[idx] = ordersData.filter(order => {
            const orderDate = order.date ? new Date(order.date).toDateString() : (order.createdAt ? new Date(order.createdAt).toDateString() : null);
            return orderDate === date.toDateString();
          }).length;

          // Count completed orders (where orderReceivedStatus === "complete") for this date
          dailyCompleted[idx] = ordersData.filter(order => {
            const orderDate = order.date ? new Date(order.date).toDateString() : (order.createdAt ? new Date(order.createdAt).toDateString() : null);
            return orderDate === date.toDateString() && order.orderReceivedStatus === "complete";
          }).length;
        });


        setChartData({
          labels,
          received: dailyReceived,
          completed: dailyCompleted
        });
      } catch (error) {
        // Silently handled
      }
    };

    fetchChartData();
  }, [ordersRange, callApi, serverUrl]);

  // Fetch all chart data (Category, OrderMode, Artwork, TopClients) in a single fast aggregation call
  useEffect(() => {
    const fetchAllChartStats = async () => {
      try {
        if (!callApi || !serverUrl) return;

        const res = await callApi({
          url: `${serverUrl}/dashboard/chart-stats`,
          method: "GET",
          showSuccessToast: false,
          needsLoader: false,
        }).catch(() => null);

        const stats = res?.data?.data || res?.data || {};
        if (stats.categoryData) setCategoryData(stats.categoryData);
        if (stats.orderModeStats) setOrderModeStats(stats.orderModeStats);
        if (stats.artworkStats) setArtworkStats(stats.artworkStats);
        if (stats.topClients) setTopClients(stats.topClients);
      } catch (error) {
        // Silently handled
      }
    };

    fetchAllChartStats();
  }, [callApi, serverUrl]);

  // Fetch process approval stats for radar chart
  useEffect(() => {
    const fetchProcessApprovalStats = async () => {
      try {
        if (!callApi || !serverUrl) return;

        // 1. Try dedicated dashboard endpoint
        const res = await callApi({
          url: `${serverUrl}/dashboard/process-approval-stats`,
          method: "GET",
          showSuccessToast: false,
          needsLoader: false
        }).catch(() => null);

        const statsData = res?.data?.data || res?.data;
        if (statsData && Array.isArray(statsData.complete) && (statsData.complete.some(c => c >= 0) || statsData.pending.some(p => p >= 0))) {
          setProcessApprovalStats(statsData);
          return;
        }

        // 2. Fallback: fetch module items directly if backend endpoint returns empty
        const [foilsRes, embossRes, dieRes, printRes, coatRes] = await Promise.all([
          callApi({ url: `${serverUrl}/foils?status=1&limit=5000`, method: "GET", showSuccessToast: false, needsLoader: false }).catch(() => null),
          callApi({ url: `${serverUrl}/emboss?status=1&limit=5000`, method: "GET", showSuccessToast: false, needsLoader: false }).catch(() => null),
          callApi({ url: `${serverUrl}/die-drawing?status=1&limit=5000`, method: "GET", showSuccessToast: false, needsLoader: false }).catch(() => null),
          callApi({ url: `${serverUrl}/printing-plate?status=1&limit=5000`, method: "GET", showSuccessToast: false, needsLoader: false }).catch(() => null),
          callApi({ url: `${serverUrl}/coating-plate?status=1&limit=5000`, method: "GET", showSuccessToast: false, needsLoader: false }).catch(() => null),
        ]);

        const getItems = (r) => Array.isArray(r?.data?.data?.data) ? r.data.data.data : (Array.isArray(r?.data?.data) ? r.data.data : []);

        const foilsList = getItems(foilsRes);
        const embossList = getItems(embossRes);
        const dieList = getItems(dieRes);
        const printList = getItems(printRes);
        const coatList = getItems(coatRes);

        // Foils: count primary rows matching Foils.jsx preFilters
        const foilsPending = foilsList.filter(i => !i.foilsStatus || i.foilsStatus === "pending").length;
        const foilsDraft = foilsList.filter(i => String(i.foilsStatus).toLowerCase() === "draft").length;
        const foilsComplete = foilsList.filter(i => ["sent", "complete", "completed", "done"].includes(String(i.foilsStatus).toLowerCase())).length;

        // Emboss: count primary rows matching Emboss.jsx preFilters
        const embossPending = embossList.filter(i => !i.embossStatus || i.embossStatus === "pending").length;
        const embossDraft = embossList.filter(i => String(i.embossStatus).toLowerCase() === "draft").length;
        const embossComplete = embossList.filter(i => ["sent", "complete", "completed", "done"].includes(String(i.embossStatus).toLowerCase())).length;

        // Die Drawing: count primary rows matching DieDrawing.jsx preFilters
        const diePending = dieList.filter(i => !["complete", "done", "Done", "Complete", "draft"].includes(String(i.dieDrawingStatus))).length;
        const dieDraft = dieList.filter(i => String(i.dieDrawingStatus).toLowerCase() === "draft").length;
        const dieComplete = dieList.filter(i => ["complete", "done", "Done", "Complete"].includes(String(i.dieDrawingStatus))).length;

        // Print Plate: count primary rows matching PrintingPlate.jsx preFilters
        const printPending = printList.filter(i => (!i.printingPlateStatus || i.printingPlateStatus === "pending") && !/^(Sent|complete|done|draft)/i.test(String(i.printingPlateStatus || ""))).length;
        const printDraft = printList.filter(i => String(i.printingPlateStatus).toLowerCase() === "draft").length;
        const printComplete = printList.filter(i => /^(Sent|complete|done)/i.test(String(i.printingPlateStatus || ""))).length;

        // Coating Plate: count primary rows matching CoatingPlate.jsx preFilters
        const coatPending = coatList.filter(i => (!i.coatingPlateStatus || i.coatingPlateStatus === "pending") && !/^(Sent|complete|done|draft)/i.test(String(i.coatingPlateStatus || ""))).length;
        const coatDraft = coatList.filter(i => String(i.coatingPlateStatus).toLowerCase() === "draft").length;
        const coatComplete = coatList.filter(i => /^(Sent|complete|done)/i.test(String(i.coatingPlateStatus || ""))).length;

        setProcessApprovalStats({
          labels: ['Foils', 'Emboss', 'Die Drawing', 'Print Plate', 'Coating Plate'],
          complete: [foilsComplete, embossComplete, dieComplete, printComplete, coatComplete],
          pending: [foilsPending, embossPending, diePending, printPending, coatPending],
          draft: [foilsDraft, embossDraft, dieDraft, printDraft, coatDraft],
        });
      } catch (error) {
        // Silently handled
      }
    };
    fetchProcessApprovalStats();
  }, [callApi, serverUrl]);



  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        labels: { color: '#64748b', font: { size: 10, family: 'Sora' }, boxWidth: 10, padding: 8 }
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
      tooltip: { callbacks: { label: (c) => ` ${c.label}: ${c.parsed}%` } }
    }
  };

  const ordersLineData = {
    labels: chartData.labels.length > 0 ? chartData.labels : ['Mon 27', 'Tue 28', 'Wed 01', 'Thu 02', 'Fri 03', 'Sat 04', 'Sun 05'],
    datasets: [
      {
        label: 'Orders Received',
        data: chartData.received.length > 0 ? chartData.received : [5, 8, 4, 12, 7, 9, 6],
        borderColor: '#3b82f6',
        backgroundColor: 'rgba(59,130,246,0.1)',
        fill: true,
        tension: 0.4,
        pointRadius: 4,
        borderWidth: 2
      },
      {
        label: 'Completed',
        data: chartData.completed.length > 0 ? chartData.completed : [3, 6, 4, 8, 5, 7, 4],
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
    labels: categoryData.labels.length > 0 ? categoryData.labels : ['Box', 'Label', 'Brochure', 'Leaflet', 'Catch Cover'],
    datasets: [{
      data: categoryData.data.length > 0 ? categoryData.data : [38, 25, 18, 12, 7],
      backgroundColor: ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6'],
      borderWidth: 0
    }]
  };

  const artworkBarData = {
    labels: artworkStats.labels.length > 0 ? artworkStats.labels : ['Pending', 'Sent for Approval', 'Complete'],
    datasets: [{
      label: '',
      data: artworkStats.data.length > 0 ? artworkStats.data : [15, 9, 22],
      backgroundColor: ['#f59e0b', '#3b82f6', '#10b981'],
      borderRadius: 12,
      barThickness: 40,
      categoryPercentage: 0.8,
      barPercentage: 0.9
    }]
  };

  const orderModeData = {
    labels: orderModeStats.labels.length > 0 ? orderModeStats.labels : ['Email', 'WhatsApp', 'Courier', 'Phone'],
    datasets: [{
      label: '',
      data: orderModeStats.data.length > 0 ? orderModeStats.data : [18, 12, 5, 3],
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
    labels: ['Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'],
    datasets: [
      { label: 'Produced', data: [82, 95, 74, 110, 98, 43], backgroundColor: 'rgba(59,130,246,0.85)', borderRadius: 5, barThickness: 10 },
      { label: 'Target', data: [90, 90, 90, 100, 100, 80], backgroundColor: 'rgba(16,185,129,0.2)', borderRadius: 5, barThickness: 10 }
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
      <Helmet><title>Dashboard | Parthoffset</title></Helmet>

      {/* ── ALERT ── */}
      {/* <div className="db-alert-strip blue">
        <span className="db-alert-icon">⚠️</span>
        <div className="db-alert-text">
          You have <strong className="blue">{loading ? "−" : pendingItems.orderReceived} pending orders</strong> awaiting Sales Order Booking and <strong className="blue">{loading ? "−" : pendingItems.artwork} artworks</strong> waiting for designer approval today.
        </div>
        <div className="db-alert-action">Review Now</div>
      </div> */}

      {/* ── KPI SECTION ── */}
      <div className="db-section-title">📌 Pending Items — Needs Your Attention</div>
      <div className="db-kpi-grid db-kpi-grid-5">
        <div className="db-kpi-card blue clickable-card" onClick={() => handleCardClick('order-received')}>
          <div className="db-kpi-label">Pending Order Receive</div>
          <div className="db-kpi-value">{loading ? "−" : pendingItems.orderReceived}</div>
          <div className="db-kpi-sub">Orders waiting to be processed</div>
          <div className="db-kpi-icon">📥</div>
        </div>
        <div className="db-kpi-card green clickable-card" onClick={() => handleCardClick('sales-order-booking')}>
          <div className="db-kpi-label">Pending Sales Booking</div>
          <div className="db-kpi-value">{loading ? "−" : pendingItems.salesOrderBooking}</div>
          <div className="db-kpi-sub">SOB entries to complete</div>
          <div className="db-kpi-icon">📋</div>
        </div>
        <div className="db-kpi-card amber clickable-card" onClick={() => handleCardClick('art-work')}>
          <div className="db-kpi-label">Pending Artwork</div>
          <div className="db-kpi-value">{loading ? "−" : pendingItems.artwork}</div>
          <div className="db-kpi-sub">Awaiting designer approval</div>
          <div className="db-kpi-icon">🎨</div>
        </div>
        <div className="db-kpi-card red clickable-card" onClick={() => handleCardClick('job-sheet-preparation')}>
          <div className="db-kpi-label">Pending Jobsheet</div>
          <div className="db-kpi-value">{loading ? "−" : pendingItems.jobsheet}</div>
          <div className="db-kpi-sub">Job sheets to prepare</div>
          <div className="db-kpi-icon">📄</div>
        </div>
        <div className="db-kpi-card purple clickable-card" onClick={() => handleCardClick('job-card-generate')}>
          <div className="db-kpi-label">Pending Jobcard</div>
          <div className="db-kpi-value">{loading ? "−" : pendingItems.jobcard}</div>
          <div className="db-kpi-sub">Ready to generate jobcard</div>
          <div className="db-kpi-icon">🃏</div>
        </div>
      </div>

      {/* ── PIPELINE SECTION ── */}
      <div className="db-section-title">🔄 Production Pipeline — Order to Delivery Flow</div>
      <div className="db-pipeline-grid db-pipeline-grid-8">
        <div className="db-pipe-head">Step-by-Step Order Journey — Received → Delivered</div>
        <div className="db-pipe-step">
          <div className="db-pipe-num">{loading ? "−" : totalItems.orderReceived}</div><div className="db-pipe-label">Order<br />Received</div><div className="db-pipe-pending">{loading ? "−" : pendingItems.orderReceived} Pending</div>
        </div>
        <div className="db-pipe-step">
          <div className="db-pipe-num">{loading ? "−" : totalItems.salesOrderBooking}</div><div className="db-pipe-label">Sales Order<br />Booking</div><div className="db-pipe-pending">{loading ? "−" : pendingItems.salesOrderBooking} Pending</div>
        </div>
        <div className="db-pipe-step">
          <div className="db-pipe-num">{loading ? "−" : totalItems.artwork}</div><div className="db-pipe-label">Artwork<br />Ready</div><div className="db-pipe-pending">{loading ? "−" : pendingItems.artwork} Pending</div>
        </div>
        <div className="db-pipe-step">
          <div className="db-pipe-num">{loading ? "−" : totalItems.jobsheet}</div><div className="db-pipe-label">Jobsheet<br />Prepared</div><div className="db-pipe-pending">{loading ? "−" : pendingItems.jobsheet} Pending</div>
        </div>
        <div className="db-pipe-step">
          <div className="db-pipe-num">{loading ? "−" : totalItems.jobcard}</div><div className="db-pipe-label">Jobcard<br />Generated</div><div className="db-pipe-pending">{loading ? "−" : pendingItems.jobcard} Pending</div>
        </div>
        <div
          className="db-pipe-step clickable-card"
          onClick={() => navigate("/admin/order-received", { state: { activeTab: "complete" } })}
          style={{ cursor: "pointer" }}
        >
          <div className="db-pipe-num">{loading ? "−" : (totalItems.completedOrders || 6)}</div>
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
            {(categoryData.labels.length > 0 ? categoryData.labels : ['Box', 'Label', 'Brochure', 'Leaflet', 'Catch Cover']).map((lab, i) => (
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
          <div className="db-card-subtitle">Actual production vs. target each month</div>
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
            {(topClients.length > 0 ? topClients : [
              { label: 'Nabros Pharma Pvt. Ltd.', val: '45,060 units', color: '#3b82f6', icon: '🏭', bg: 'rgba(59,130,246,0.1)', width: '90%' },
              { label: 'Poonam Kansara', val: '24,000 units', color: '#10b981', icon: '🏥', bg: 'rgba(16,185,129,0.1)', width: '55%' },
              { label: 'Bueno Salud Care India', val: '18,500 units', color: '#f59e0b', icon: '💊', bg: 'rgba(245,158,11,0.1)', width: '42%' },
              { label: 'Aayushi Pharmaceuticals', val: '12,200 units', color: '#8b5cf6', icon: '🔬', bg: 'rgba(139,92,246,0.1)', width: '28%' }
            ]).map((c, i) => {
              const colors = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'];
              const icons = ['🏭', '🏥', '💊', '🔬'];
              const color = colors[i] || colors[0];
              const bg = `rgba(${color === '#3b82f6' ? '59,130,246' : color === '#10b981' ? '16,185,129' : color === '#f59e0b' ? '245,158,11' : '139,92,246'},0.1)`;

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
                      font: { size: 10, family: "Sora", weight: "600" },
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

export default Dashboard;
