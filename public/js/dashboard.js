const tokenKey = 'devpulse_token';
const userKey = 'devpulse_user';
const token = localStorage.getItem(tokenKey);
let user;

try {
  user = JSON.parse(localStorage.getItem(userKey) || 'null');
} catch (error) {
  user = null;
}

if (!token || !user || typeof user.full_name !== 'string') {
  localStorage.removeItem(tokenKey);
  localStorage.removeItem(userKey);
  window.location.replace('/');
} else {
  initializeDashboard();
}

function initializeDashboard() {
  const servicesContainer = document.getElementById('services-container');
  const alertsContainer = document.getElementById('alerts-container');
  const serviceModal = document.getElementById('service-modal');
  const serviceForm = document.getElementById('service-form');
  const pingModal = document.getElementById('ping-modal');
  const pingForm = document.getElementById('ping-form');
  const historyModal = document.getElementById('history-modal');
  const historyList = document.getElementById('history-list');
  let cachedServices = [];

  document.getElementById('nav-user-info').textContent = `${user.full_name} (${user.role || 'developer'})`;
  document.getElementById('logout-btn').addEventListener('click', () => {
    localStorage.removeItem(tokenKey);
    localStorage.removeItem(userKey);
    window.location.replace('/');
  });

  function showError(message) {
    const errorBox = document.getElementById('dashboard-error');
    errorBox.textContent = message;
    errorBox.classList.add('error');
  }

  function clearError() {
    const errorBox = document.getElementById('dashboard-error');
    errorBox.textContent = '';
    errorBox.classList.remove('error');
  }

  async function apiRequest(url, options) {
    const requestOptions = options || {};
    const headers = {
      Authorization: `Bearer ${token}`,
      ...(requestOptions.body ? { 'Content-Type': 'application/json' } : {}),
      ...requestOptions.headers
    };

    let response;
    try {
      response = await fetch(url, { ...requestOptions, headers });
    } catch (error) {
      throw new Error('Unable to reach the DevPulse server.');
    }

    const data = await response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 403) {
      localStorage.removeItem(tokenKey);
      localStorage.removeItem(userKey);
      window.location.replace('/');
      throw new Error('Your session expired. Please sign in again.');
    }
    if (!response.ok) {
      throw new Error(data.error || 'The request could not be completed.');
    }
    return data;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[character]);
  }

  function asNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  async function loadSummary() {
    const { kpis, alerts } = await apiRequest('/api/services/dashboard/summary');
    document.getElementById('kpi-spend').textContent = `$${asNumber(kpis.total_spend).toFixed(2)}`;
    document.getElementById('kpi-budget').textContent = `of $${asNumber(kpis.total_budget).toFixed(2)} total budget`;
    document.getElementById('kpi-services').textContent = String(kpis.total_services);
    document.getElementById('kpi-health-ratio').textContent =
      `${kpis.healthy_count || 0} healthy · ${kpis.impaired_count || 0} impaired`;
    document.getElementById('kpi-latency').textContent = `${asNumber(kpis.avg_latency_ms)} ms`;
    document.getElementById('kpi-alerts').textContent = String(kpis.open_alerts_count);
    renderAlerts(alerts);
  }

  function renderAlerts(alerts) {
    if (!Array.isArray(alerts) || alerts.length === 0) {
      alertsContainer.innerHTML = '<div class="empty-state">All systems nominal. Zero open alerts.</div>';
      return;
    }

    alertsContainer.innerHTML = alerts.map((alert) => {
      const severity = ['critical', 'medium', 'low'].includes(alert.severity) ? alert.severity : 'medium';
      const alertId = Number(alert.alert_id);
      if (!Number.isSafeInteger(alertId) || alertId <= 0) {
        return '';
      }

      return `
        <article class="alert-item ${severity}">
          <div class="alert-top">
            <span><strong>${escapeHtml(alert.service_name)}</strong> · ${escapeHtml(alert.provider)}</span>
            <span>${escapeHtml(severity.toUpperCase())}</span>
          </div>
          <p class="alert-msg">${escapeHtml(alert.message)}</p>
          <button type="button" class="btn btn-ghost btn-sm" data-action="resolve-alert" data-alert-id="${alertId}">Mark Resolved</button>
        </article>
      `;
    }).join('');
  }

  async function resolveAlert(alertId) {
    await apiRequest(`/api/services/alerts/${alertId}/resolve`, { method: 'PATCH' });
    await refreshAll();
  }

  async function loadServices() {
    const params = new URLSearchParams();
    const provider = document.getElementById('filter-provider').value;
    const status = document.getElementById('filter-status').value;
    if (provider) params.set('provider', provider);
    if (status) params.set('status', status);

    const query = params.toString();
    cachedServices = await apiRequest(`/api/services${query ? `?${query}` : ''}`);
    renderServices(cachedServices);
  }

  function buildSparkline(avgLatency, status) {
    const stroke = status === 'down' ? '#fb7185' : status === 'degraded' ? '#fbbf24' : '#34d399';
    const base = Math.min(Math.max(Number(avgLatency) || 40, 15), 900);
    const points = [0.75, 1.1, 0.85, 1.25, 0.9, 1.05, 0.8].map((multiplier, index) => {
      const x = index * 12;
      const normalized = Math.min((base * multiplier) / 1000, 1);
      const y = Math.round(20 - normalized * 16);
      return `${x},${y}`;
    }).join(' ');

    return `
      <svg class="sparkline-svg" viewBox="0 0 74 22" fill="none" aria-hidden="true">
        <polyline points="${points}" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    `;
  }

  function renderServices(services) {
    if (!Array.isArray(services) || services.length === 0) {
      servicesContainer.innerHTML = '<div class="empty-state">No cloud services found. Select “Register Service” to add your first endpoint.</div>';
      return;
    }

    servicesContainer.innerHTML = services.map((service) => {
      const serviceId = Number(service.service_id);
      if (!Number.isSafeInteger(serviceId) || serviceId <= 0) {
        return '';
      }

      const spend = asNumber(service.current_spend);
      const budget = asNumber(service.monthly_budget);
      const rawPercentage = budget > 0 ? Math.round((spend / budget) * 100) : 0;
      const percentage = Math.max(0, Math.min(rawPercentage, 100));
      const status = ['healthy', 'degraded', 'down', 'retired'].includes(service.status)
        ? service.status
        : 'unknown';
      const barClass = rawPercentage >= 100 ? 'over' : rawPercentage >= 85 ? 'warn' : '';

      return `
        <article class="service-card">
          <div class="service-top">
            <div>
              <div class="service-title">
                <span class="badge badge-provider">${escapeHtml(service.provider)}</span>
                ${escapeHtml(service.service_name)}
              </div>
              <div class="service-url">${escapeHtml(service.endpoint_url)}</div>
            </div>
            <span class="badge badge-${status}">${escapeHtml(status)}</span>
          </div>
          <div class="budget-row">
            <span>Monthly Spend: <strong>$${spend.toFixed(2)}</strong> / $${budget.toFixed(2)}</span>
            <span>${rawPercentage}% used</span>
          </div>
          <div class="progress-track" aria-label="${percentage}% of budget used">
            <div class="progress-fill ${barClass}" style="width: ${percentage}%"></div>
          </div>
          <div class="service-meta">
            <div class="telemetry-strip">
              ${buildSparkline(asNumber(service.avg_latency_ms), status)}
              <span><strong>${asNumber(service.avg_latency_ms)} ms</strong> avg · <strong>${asNumber(service.open_alerts)}</strong> alerts</span>
            </div>
            <div class="service-actions">
              <button type="button" class="btn btn-primary btn-sm" data-action="probe" data-service-id="${serviceId}">Live Probe</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="history" data-service-id="${serviceId}">History</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="ping" data-service-id="${serviceId}">Simulate</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="edit" data-service-id="${serviceId}">Edit</button>
              <button type="button" class="btn btn-danger btn-sm" data-action="delete" data-service-id="${serviceId}">Delete</button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  function openServiceModal(service) {
    serviceForm.reset();
    document.getElementById('svc-id').value = service ? service.service_id : '';
    document.getElementById('service-modal-title').textContent = service ? 'Edit Cloud Service' : 'Register Cloud Service';
    if (service) {
      document.getElementById('svc-name').value = service.service_name;
      document.getElementById('svc-provider').value = service.provider;
      document.getElementById('svc-url').value = service.endpoint_url;
      document.getElementById('svc-budget').value = service.monthly_budget;
      document.getElementById('svc-spend').value = service.current_spend;
      document.getElementById('svc-status').value = service.status;
    }
    serviceModal.classList.add('open');
    document.getElementById('svc-name').focus();
  }

  async function saveService(event) {
    event.preventDefault();
    const id = document.getElementById('svc-id').value;
    const payload = {
      service_name: document.getElementById('svc-name').value.trim(),
      provider: document.getElementById('svc-provider').value,
      endpoint_url: document.getElementById('svc-url').value.trim(),
      monthly_budget: Number(document.getElementById('svc-budget').value),
      current_spend: Number(document.getElementById('svc-spend').value),
      status: document.getElementById('svc-status').value
    };

    try {
      await apiRequest(id ? `/api/services/${id}` : '/api/services', {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(payload)
      });
      serviceModal.classList.remove('open');
      clearError();
      await refreshAll();
    } catch (error) {
      showError(error.message);
    }
  }

  async function deleteService(serviceId) {
    if (!window.confirm('Delete this cloud service and all its telemetry logs?')) {
      return;
    }
    try {
      await apiRequest(`/api/services/${serviceId}`, { method: 'DELETE' });
      clearError();
      await refreshAll();
    } catch (error) {
      showError(error.message);
    }
  }

  function openPingModal(serviceId) {
    document.getElementById('ping-svc-id').value = serviceId;
    document.getElementById('ping-code').value = '200';
    document.getElementById('ping-latency').value = '65';
    pingModal.classList.add('open');
    document.getElementById('ping-code').focus();
  }

  async function recordPing(event) {
    event.preventDefault();
    const serviceId = document.getElementById('ping-svc-id').value;
    const payload = {
      status_code: Number(document.getElementById('ping-code').value),
      latency_ms: Number(document.getElementById('ping-latency').value)
    };

    try {
      await apiRequest(`/api/services/${serviceId}/logs`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      pingModal.classList.remove('open');
      clearError();
      await refreshAll();
    } catch (error) {
      showError(error.message);
    }
  }

  async function runLiveProbe(serviceId, button) {
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = 'Probing...';
    try {
      await apiRequest(`/api/services/${serviceId}/probe`, { method: 'POST' });
      clearError();
      await refreshAll();
    } catch (error) {
      showError(error.message);
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
  }

  async function openHistoryModal(serviceId, serviceName) {
    document.getElementById('history-modal-title').textContent = `Telemetry History — ${serviceName}`;
    historyList.innerHTML = '<div class="empty-state">Fetching logs from MySQL...</div>';
    historyModal.classList.add('open');

    try {
      const logs = await apiRequest(`/api/services/${serviceId}/logs`);
      if (!Array.isArray(logs) || logs.length === 0) {
        historyList.innerHTML = '<div class="empty-state">No health checks recorded yet. Click "Live Probe" to test this endpoint.</div>';
        return;
      }

      const recentLogs = logs.slice(0, 20).reverse();
      const latencies = recentLogs.map((log) => asNumber(log.latency_ms));
      const maxLatency = Math.max(...latencies, 100);
      const peakLatency = Math.max(...latencies);
      const barsHtml = recentLogs.map((log) => {
        const latency = asNumber(log.latency_ms);
        const heightPct = Math.max(Math.round((latency / maxLatency) * 100), 6);
        const success = Number(log.is_success) === 1;
        const barClass = !success ? 'fail' : latency > 1000 ? 'slow' : 'pass';
        const checkedAt = new Date(log.checked_at);
        const timeLabel = Number.isNaN(checkedAt.getTime())
          ? 'Unknown'
          : checkedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const title = `${latency} ms · HTTP ${asNumber(log.status_code)} (${timeLabel})`;

        return `
          <div class="chart-bar-wrap" title="${escapeHtml(title)}">
            <div class="chart-bar ${barClass}" style="height: ${heightPct}%;"></div>
          </div>
        `;
      }).join('');

      historyList.innerHTML = `
        <div class="chart-container">
          <div class="chart-header">
            <span>LATENCY DISTRIBUTION (LAST ${recentLogs.length} PROBES)</span>
            <span>PEAK: <strong style="color: var(--text-main);">${peakLatency} ms</strong></span>
          </div>
          <div class="chart-bars">
            ${barsHtml}
          </div>
          <div class="chart-footer">
            <span>OLDER</span>
            <span>HOVER BARS FOR EXACT MS · LATEST</span>
          </div>
        </div>
        <table class="history-table">
          <thead>
            <tr>
              <th scope="col">Timestamp</th>
              <th scope="col">HTTP</th>
              <th scope="col">Latency</th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            ${logs.map((log) => {
              const date = new Date(log.checked_at);
              const timestamp = Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString();
              const success = Number(log.is_success) === 1;
              return `
                <tr>
                  <td>${escapeHtml(timestamp)}</td>
                  <td><strong>${asNumber(log.status_code)}</strong></td>
                  <td>${asNumber(log.latency_ms)} ms</td>
                  <td><span class="badge ${success ? 'badge-healthy' : 'badge-down'}">${success ? 'PASS' : 'FAIL'}</span></td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    } catch (error) {
      historyList.textContent = error.message || 'Unable to load telemetry history.';
    }
  }

  async function refreshAll() {
    const results = await Promise.allSettled([loadSummary(), loadServices()]);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) {
      showError(failed.reason.message || 'Unable to load the dashboard.');
    } else {
      clearError();
    }
  }

  document.getElementById('open-add-modal').addEventListener('click', () => openServiceModal(null));
  document.getElementById('filter-provider').addEventListener('change', () => loadServices().catch(error => showError(error.message)));
  document.getElementById('filter-status').addEventListener('change', () => loadServices().catch(error => showError(error.message)));
  serviceForm.addEventListener('submit', saveService);
  pingForm.addEventListener('submit', recordPing);

  servicesContainer.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const serviceId = Number(button.dataset.serviceId);
    const service = cachedServices.find(item => Number(item.service_id) === serviceId);

    if (button.dataset.action === 'probe') runLiveProbe(serviceId, button);
    if (button.dataset.action === 'history' && service) openHistoryModal(serviceId, service.service_name);
    if (button.dataset.action === 'ping') openPingModal(serviceId);
    if (button.dataset.action === 'edit' && service) openServiceModal(service);
    if (button.dataset.action === 'delete') deleteService(serviceId);
  });

  alertsContainer.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action="resolve-alert"]');
    if (!button) return;
    resolveAlert(Number(button.dataset.alertId)).catch(error => showError(error.message));
  });

  document.getElementById('close-service-modal').addEventListener('click', () => serviceModal.classList.remove('open'));
  document.getElementById('cancel-service-modal').addEventListener('click', () => serviceModal.classList.remove('open'));
  document.getElementById('close-ping-modal').addEventListener('click', () => pingModal.classList.remove('open'));
  document.getElementById('cancel-ping-modal').addEventListener('click', () => pingModal.classList.remove('open'));
  document.getElementById('close-history-modal').addEventListener('click', () => historyModal.classList.remove('open'));
  document.getElementById('done-history-modal').addEventListener('click', () => historyModal.classList.remove('open'));

  [serviceModal, pingModal, historyModal].forEach((modal) => {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) modal.classList.remove('open');
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      serviceModal.classList.remove('open');
      pingModal.classList.remove('open');
      historyModal.classList.remove('open');
    }
  });

  refreshAll();
}
